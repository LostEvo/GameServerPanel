package files

import (
	"context"
	"errors"
	"fmt"
	"io"
	"mime"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"os"
	"path"
	"strings"
	"syscall"
	"time"
)

// maxPullURLLength begrenzt Adressen für Downloads.
const maxPullURLLength = 2048

// maxPullRedirects: so vielen Weiterleitungen folgt ein Download höchstens.
const maxPullRedirects = 5

// PullOptions steuern Downloads per URL.
type PullOptions struct {
	// MaxBytes begrenzt eine Datei zusätzlich zum Speicherplatz (0 = nur Speicherplatz).
	MaxBytes int64
	// Timeout begrenzt einen Download insgesamt (Standard 1 h).
	Timeout time.Duration
	// AllowPrivate erlaubt Ziele in privaten Netzen. Nur für Tests: sonst könnten Nutzer über den Daemon
	// Dienste der Node oder des internen Netzes erreichen (SSRF).
	AllowPrivate bool
	// UserAgent wird bei Anfragen mitgeschickt.
	UserAgent string
}

func (o PullOptions) withDefaults() PullOptions {
	if o.Timeout <= 0 {
		o.Timeout = time.Hour
	}
	if o.UserAgent == "" {
		o.UserAgent = "gsp-daemon"
	}
	return o
}

// blockedPrefixes sind Netze, die ein Download nie erreichen darf.
var blockedPrefixes = func() []netip.Prefix {
	var list []netip.Prefix
	for _, raw := range []string{
		"0.0.0.0/8", "10.0.0.0/8", "100.64.0.0/10", "127.0.0.0/8", "169.254.0.0/16", "172.16.0.0/12",
		"192.0.0.0/24", "192.0.2.0/24", "192.88.99.0/24", "192.168.0.0/16", "198.18.0.0/15",
		"198.51.100.0/24", "203.0.113.0/24", "224.0.0.0/4", "240.0.0.0/4",
		"::/128", "::1/128", "64:ff9b::/96", "64:ff9b:1::/48", "100::/64", "2001::/23", "2001:db8::/32",
		"2002::/16", "fc00::/7", "fe80::/10", "fec0::/10", "ff00::/8",
	} {
		list = append(list, netip.MustParsePrefix(raw))
	}
	return list
}()

// PublicAddress meldet, ob eine Adresse im öffentlichen Internet liegt.
func PublicAddress(addr netip.Addr) bool {
	addr = addr.Unmap()
	if !addr.IsValid() || addr.Zone() != "" {
		return false
	}
	for _, prefix := range blockedPrefixes {
		if prefix.Contains(addr) {
			return false
		}
	}
	return true
}

// ParsePullURL prüft eine Adresse für einen Download: nur http und https, mit Hostnamen.
func ParsePullURL(raw string) (*url.URL, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" || len(raw) > maxPullURLLength {
		return nil, ErrInvalidURL
	}
	target, err := url.Parse(raw)
	if err != nil || (target.Scheme != "http" && target.Scheme != "https") || target.Hostname() == "" {
		return nil, ErrInvalidURL
	}
	target.Fragment = ""
	return target, nil
}

// pullClient baut einen HTTP-Client, der jede Verbindung erst nach der Namensauflösung prüft. So helfen
// auch DNS-Rebinding und Weiterleitungen nicht, ein privates Ziel zu erreichen. Proxys aus der Umgebung
// werden absichtlich nicht genutzt: die Prüfung gälte sonst nur dem Proxy.
func (f *Filesystem) pullClient() *http.Client {
	dialer := &net.Dialer{
		Timeout:   15 * time.Second,
		KeepAlive: 30 * time.Second,
		Control: func(_, address string, _ syscall.RawConn) error {
			if f.pull.AllowPrivate {
				return nil
			}
			addrPort, err := netip.ParseAddrPort(address)
			if err != nil || !PublicAddress(addrPort.Addr()) {
				return ErrInvalidURL
			}
			return nil
		},
	}
	transport := &http.Transport{
		Proxy:                 nil,
		DialContext:           dialer.DialContext,
		TLSHandshakeTimeout:   15 * time.Second,
		ResponseHeaderTimeout: 30 * time.Second,
		MaxIdleConns:          4,
		IdleConnTimeout:       30 * time.Second,
		ForceAttemptHTTP2:     true,
	}
	return &http.Client{
		Transport: transport,
		CheckRedirect: func(req *http.Request, via []*http.Request) error {
			if len(via) >= maxPullRedirects {
				return failure(ErrInvalidURL, "Zu viele Weiterleitungen.")
			}
			if req.URL.Scheme != "http" && req.URL.Scheme != "https" {
				return ErrInvalidURL
			}
			return nil
		},
	}
}

// Pull lädt eine Datei in einen Ordner. Der Name kommt aus name, sonst aus Content-Disposition oder der
// Adresse; ist er belegt, wird " (2)" … angehängt. Rückgabe ist der Pfad der neuen Datei.
func (f *Filesystem) Pull(ctx context.Context, target *url.URL, rawDir, name string, progress Progress) (string, error) {
	if progress == nil {
		progress = noProgress{}
	}
	dir, err := Clean(rawDir)
	if err != nil {
		return "", err
	}
	if f.Denied(dir) {
		return "", ErrDenied
	}
	ctx, cancel := context.WithTimeout(ctx, f.pull.Timeout)
	defer cancel()
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, target.String(), nil)
	if err != nil {
		return "", ErrInvalidURL
	}
	request.Header.Set("User-Agent", f.pull.UserAgent)
	client := f.pullClient()
	defer client.CloseIdleConnections()
	response, err := client.Do(request)
	if err != nil {
		var known *Error
		if errors.As(err, &known) {
			return "", known
		}
		if ctx.Err() != nil && errors.Is(context.Cause(ctx), context.Canceled) {
			return "", context.Canceled
		}
		return "", failure(ErrInvalidURL, "Die Adresse ist nicht erreichbar.")
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		return "", failure(ErrInvalidURL, fmt.Sprintf("Der Server antwortete mit Status %d.", response.StatusCode))
	}
	limit := f.writeLimit(0)
	if f.pull.MaxBytes > 0 && (limit < 0 || f.pull.MaxBytes < limit) {
		limit = f.pull.MaxBytes
	}
	if limit >= 0 && response.ContentLength > limit {
		return "", ErrDiskFull
	}
	progress.SetTotal(max(response.ContentLength, 0))

	if name == "" {
		name = pullFileName(response)
	}
	root, err := f.openRoot()
	if err != nil {
		return "", err
	}
	defer root.Close()
	if err := f.mkdirAll(root, dir); err != nil {
		return "", err
	}
	final, err := f.uniqueName(root, path.Join(dir, name))
	if err != nil {
		return "", err
	}
	if f.Denied(final) {
		return "", ErrDenied
	}
	temp := path.Join(dir, ".gsp-"+randomID()+".tmp")
	file, err := root.OpenFile(temp, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o644)
	if err != nil {
		return "", mapError(err)
	}
	written, copyErr := copyLimited(file, &progressReader{reader: response.Body, progress: progress}, limit)
	closeErr := file.Close()
	if copyErr == nil {
		copyErr = closeErr
	}
	if copyErr == nil {
		copyErr = root.Lchown(temp, f.uid, f.gid)
	}
	if copyErr == nil {
		// Der Name kann inzwischen belegt sein; dann den nächsten freien wählen.
		if final, copyErr = f.uniqueName(root, final); copyErr == nil {
			copyErr = root.Rename(temp, final)
		}
	}
	if copyErr != nil {
		_ = root.Remove(temp)
		if ctx.Err() != nil {
			if errors.Is(ctx.Err(), context.DeadlineExceeded) {
				return "", failure(ErrInvalidURL, "Der Download hat zu lange gedauert.")
			}
			return "", context.Canceled
		}
		var known *Error
		if errors.As(copyErr, &known) {
			return "", known
		}
		if errors.Is(copyErr, io.ErrUnexpectedEOF) {
			return "", failure(ErrInvalidURL, "Die Verbindung wurde vorzeitig beendet.")
		}
		return "", mapError(copyErr)
	}
	f.quota.Adjust(written)
	return Display(final), nil
}

// pullFileName bestimmt einen sicheren Dateinamen aus der Antwort.
func pullFileName(response *http.Response) string {
	if header := response.Header.Get("Content-Disposition"); header != "" {
		if _, params, err := mime.ParseMediaType(header); err == nil {
			if name := path.Base(strings.ReplaceAll(params["filename"], "\\", "/")); ValidName(name) {
				return name
			}
		}
	}
	if name := path.Base(response.Request.URL.Path); ValidName(name) && name != "/" {
		if unescaped, err := url.PathUnescape(name); err == nil && ValidName(unescaped) {
			return unescaped
		}
		return name
	}
	return "download"
}
