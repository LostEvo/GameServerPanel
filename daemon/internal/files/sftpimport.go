package files

import (
	"context"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"net"
	"net/netip"
	"os"
	"path"
	"strconv"
	"strings"
	"syscall"
	"time"

	"github.com/pkg/sftp"
	"golang.org/x/crypto/ssh"
)

// JobSFTP holt Dateien von einem anderen Server per SFTP (z. B. aus PufferPanel oder einem Root-Server).
const JobSFTP = "sftp"

// ErrRemote: Verbindung, Anmeldung oder Lesen auf dem entfernten Server ist gescheitert.
var ErrRemote = &Error{"sftp_failed", 502, "Der entfernte SFTP-Server ist nicht erreichbar."}

const (
	sftpDialTimeout = 15 * time.Second
	// sftpImportTimeout begrenzt einen Import insgesamt.
	sftpImportTimeout = 12 * time.Hour
	// maxSFTPEntries: so viele Dateien und Ordner holt ein Import höchstens.
	maxSFTPEntries = 500_000
)

// SFTPSource beschreibt, woher ein SFTP-Import liest. Zugangsdaten werden nicht gespeichert.
type SFTPSource struct {
	Host       string `json:"host"`
	Port       int    `json:"port"`
	Username   string `json:"username"`
	Password   string `json:"password"`
	PrivateKey string `json:"privateKey"`
	// Path ist der Ordner auf dem entfernten Server (Standard: Startordner der Anmeldung).
	Path string `json:"path"`
	// HostKey ist der erwartete Fingerabdruck ("SHA256:…"); leer = jeder Schlüssel wird angenommen.
	HostKey string `json:"hostKey"`
	// AllowPrivate erlaubt Ziele in privaten Netzen (nur Admins, z. B. ein altes Panel im selben Netz).
	AllowPrivate bool `json:"allowPrivate"`
}

func (s SFTPSource) validate() error {
	host := strings.TrimSpace(s.Host)
	if host == "" || len(host) > 253 || strings.ContainsAny(host, " /\\@\x00") {
		return failure(ErrInvalidURL, "Der Host ist ungültig.")
	}
	if s.Port < 1 || s.Port > 65535 {
		return failure(ErrInvalidURL, "Der Port ist ungültig.")
	}
	if s.Username == "" || len(s.Username) > 255 || strings.ContainsRune(s.Username, 0) {
		return failure(ErrInvalidURL, "Der Benutzername ist ungültig.")
	}
	if s.Password == "" && s.PrivateKey == "" {
		return failure(ErrInvalidURL, "Passwort oder privater Schlüssel fehlt.")
	}
	if len(s.Password) > 1024 || len(s.PrivateKey) > 16*1024 || len(s.Path) > MaxPathLength ||
		strings.ContainsRune(s.Path, 0) {
		return failure(ErrInvalidURL, "Die Angaben sind zu lang.")
	}
	if s.HostKey != "" && !strings.HasPrefix(s.HostKey, "SHA256:") {
		return failure(ErrInvalidURL, "Der Fingerabdruck muss mit SHA256: beginnen.")
	}
	return nil
}

func (s SFTPSource) address() string {
	return net.JoinHostPort(strings.TrimSpace(s.Host), strconv.Itoa(s.Port))
}

// display zeigt die Quelle ohne Zugangsdaten.
func (s SFTPSource) display() string {
	remote := s.Path
	if remote == "" {
		remote = "."
	}
	return fmt.Sprintf("sftp://%s@%s/%s", s.Username, s.address(), strings.TrimPrefix(remote, "/"))
}

func (s SFTPSource) authMethods() ([]ssh.AuthMethod, error) {
	var methods []ssh.AuthMethod
	if s.PrivateKey != "" {
		var signer ssh.Signer
		var err error
		if s.Password != "" {
			signer, err = ssh.ParsePrivateKeyWithPassphrase([]byte(s.PrivateKey), []byte(s.Password))
		} else {
			signer, err = ssh.ParsePrivateKey([]byte(s.PrivateKey))
		}
		if err != nil {
			return nil, failure(ErrInvalidURL, "Der private Schlüssel lässt sich nicht lesen.")
		}
		methods = append(methods, ssh.PublicKeys(signer))
	}
	if s.Password != "" && s.PrivateKey == "" {
		password := s.Password
		methods = append(methods,
			ssh.Password(password),
			ssh.KeyboardInteractive(func(_, _ string, questions []string, _ []bool) ([]string, error) {
				answers := make([]string, len(questions))
				for i := range answers {
					answers[i] = password
				}
				return answers, nil
			}),
		)
	}
	return methods, nil
}

// dialSFTP verbindet sich; private Ziele nur mit AllowPrivate (sonst SSRF in das Netz der Node).
func (f *Filesystem) dialSFTP(ctx context.Context, source SFTPSource) (*ssh.Client, *sftp.Client, error) {
	methods, err := source.authMethods()
	if err != nil {
		return nil, nil, err
	}
	allowPrivate := source.AllowPrivate || f.pull.AllowPrivate
	dialer := &net.Dialer{
		Timeout: sftpDialTimeout,
		Control: func(_, address string, _ syscall.RawConn) error {
			if allowPrivate {
				return nil
			}
			addrPort, err := netip.ParseAddrPort(address)
			if err != nil || !PublicAddress(addrPort.Addr()) {
				return ErrInvalidURL
			}
			return nil
		},
	}
	conn, err := dialer.DialContext(ctx, "tcp", source.address())
	if err != nil {
		if errors.Is(err, ErrInvalidURL) {
			return nil, nil, failure(ErrInvalidURL, "Ziele in privaten Netzen darf nur ein Admin angeben.")
		}
		return nil, nil, failure(ErrRemote, "Der SFTP-Server ist nicht erreichbar.")
	}
	var hostKeyError error
	config := &ssh.ClientConfig{
		User: source.Username,
		Auth: methods,
		HostKeyCallback: func(_ string, _ net.Addr, key ssh.PublicKey) error {
			if source.HostKey != "" && ssh.FingerprintSHA256(key) != source.HostKey {
				hostKeyError = failure(ErrRemote, fmt.Sprintf(
					"Der Host-Schlüssel passt nicht: erwartet %s, erhalten %s.", source.HostKey, ssh.FingerprintSHA256(key)))
				return hostKeyError
			}
			return nil
		},
		Timeout: sftpDialTimeout,
	}
	_ = conn.SetDeadline(time.Now().Add(sftpDialTimeout))
	sshConn, channels, requests, err := ssh.NewClientConn(conn, source.address(), config)
	if err != nil {
		_ = conn.Close()
		if hostKeyError != nil {
			return nil, nil, hostKeyError
		}
		if strings.Contains(err.Error(), "unable to authenticate") {
			return nil, nil, failure(ErrRemote, "Der SFTP-Server hat die Anmeldung abgelehnt.")
		}
		return nil, nil, failure(ErrRemote, "Die SSH-Verbindung ist gescheitert.")
	}
	_ = conn.SetDeadline(time.Time{})
	client := ssh.NewClient(sshConn, channels, requests)
	sftpClient, err := sftp.NewClient(client)
	if err != nil {
		_ = client.Close()
		return nil, nil, failure(ErrRemote, "Der Server bietet kein SFTP an.")
	}
	return client, sftpClient, nil
}

type remoteEntry struct {
	relative string
	info     fs.FileInfo
}

// listRemote sammelt alle Einträge unter base (ohne base selbst).
func listRemote(ctx context.Context, client *sftp.Client, base string) ([]remoteEntry, int64, error) {
	var entries []remoteEntry
	var total int64
	walker := client.Walk(base)
	for walker.Step() {
		if ctx.Err() != nil {
			return nil, 0, ctx.Err()
		}
		if err := walker.Err(); err != nil {
			if walker.Path() == base {
				return nil, 0, failure(ErrRemote, "Der Ordner auf dem entfernten Server lässt sich nicht lesen.")
			}
			// Unlesbare Unterordner überspringen
			walker.SkipDir()
			continue
		}
		if walker.Path() == base {
			if !walker.Stat().IsDir() {
				return nil, 0, failure(ErrRemote, "Der Pfad auf dem entfernten Server ist kein Ordner.")
			}
			continue
		}
		relative := strings.TrimPrefix(strings.TrimPrefix(walker.Path(), base), "/")
		entries = append(entries, remoteEntry{relative: relative, info: walker.Stat()})
		if walker.Stat().Mode().IsRegular() {
			total += walker.Stat().Size()
		}
		if len(entries) > maxSFTPEntries {
			return nil, 0, failure(ErrRemote, fmt.Sprintf("Mehr als %d Dateien und Ordner.", maxSFTPEntries))
		}
	}
	return entries, total, nil
}

// ImportSFTP kopiert den Ordner source.Path des entfernten Servers nach rawDir. Vorhandene Dateien werden
// überschrieben; Symlinks, Sonderdateien und Pfade der Denylist werden übersprungen.
func (f *Filesystem) ImportSFTP(ctx context.Context, source SFTPSource, rawDir string, progress Progress) (int, error) {
	if progress == nil {
		progress = noProgress{}
	}
	dir, err := Clean(rawDir)
	if err != nil {
		return 0, err
	}
	if f.Denied(dir) {
		return 0, ErrDenied
	}
	ctx, cancel := context.WithTimeout(ctx, sftpImportTimeout)
	defer cancel()
	sshClient, client, err := f.dialSFTP(ctx, source)
	if err != nil {
		return 0, err
	}
	defer sshClient.Close()
	defer client.Close()
	// Verbindung schließen, wenn der Auftrag abgebrochen wird; sonst hinge ein Read
	stop := context.AfterFunc(ctx, func() { _ = sshClient.Close() })
	defer stop()

	base := source.Path
	if base == "" {
		if base, err = client.Getwd(); err != nil {
			base = "."
		}
	}
	base = path.Clean(base)
	entries, total, err := listRemote(ctx, client, base)
	if err != nil {
		return 0, cancelled(ctx, err)
	}
	if available := f.quota.Available(); available >= 0 && total > available {
		return 0, ErrDiskFull
	}
	progress.SetTotal(total)

	root, err := f.openRoot()
	if err != nil {
		return 0, err
	}
	defer root.Close()
	if err := f.mkdirAll(root, dir); err != nil {
		return 0, err
	}
	skipped := 0
	for _, entry := range entries {
		if ctx.Err() != nil {
			return skipped, cancelled(ctx, ctx.Err())
		}
		target, err := Clean(path.Join(dir, entry.relative))
		if err != nil || target == "." || f.Denied(target) {
			skipped++
			continue
		}
		mode := entry.info.Mode()
		switch {
		case mode.IsDir():
			if err := f.mkdirAll(root, target); err != nil {
				skipped++
			}
		case mode.IsRegular():
			if err := f.importRemoteFile(ctx, root, client, path.Join(base, entry.relative), target, entry.info, progress); err != nil {
				var known *Error
				if errors.Is(err, ErrDiskFull) || ctx.Err() != nil || (errors.As(err, &known) && known.Code == ErrRemote.Code) {
					return skipped, cancelled(ctx, err)
				}
				skipped++
			}
		default:
			skipped++
		}
	}
	return skipped, nil
}

func (f *Filesystem) importRemoteFile(
	ctx context.Context, root *os.Root, client *sftp.Client, remote, target string, info fs.FileInfo, progress Progress,
) error {
	if err := f.mkdirAll(root, parent(target)); err != nil {
		return err
	}
	var previous int64
	if existing, err := root.Lstat(target); err == nil {
		if !existing.Mode().IsRegular() {
			return ErrNotRegular
		}
		previous = existing.Size()
	}
	file, err := client.Open(remote)
	if err != nil {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		// Einzelne unlesbare Dateien überspringen
		return ErrNotFound
	}
	defer file.Close()
	mode := info.Mode().Perm() | 0o600
	written, err := f.writeAtomic(root, target, &progressReader{reader: contextReader{ctx: ctx, reader: file}, progress: progress},
		f.writeLimit(previous), mode)
	if err != nil {
		if errors.Is(err, io.ErrUnexpectedEOF) {
			return failure(ErrRemote, "Die Verbindung wurde vorzeitig beendet.")
		}
		return err
	}
	f.quota.Adjust(written - previous)
	if !info.ModTime().IsZero() {
		_ = root.Chtimes(target, info.ModTime(), info.ModTime())
	}
	return nil
}

func cancelled(ctx context.Context, err error) error {
	if ctx.Err() != nil {
		if errors.Is(ctx.Err(), context.DeadlineExceeded) {
			return failure(ErrRemote, "Der Import hat zu lange gedauert.")
		}
		return context.Canceled
	}
	return err
}

// StartSFTPImport holt im Hintergrund Dateien per SFTP in einen Ordner.
func (f *Filesystem) StartSFTPImport(source SFTPSource, dir string) (Job, error) {
	if err := source.validate(); err != nil {
		return Job{}, err
	}
	if _, err := Clean(dir); err != nil {
		return Job{}, err
	}
	return f.jobs.start(JobSFTP, source.display(), Display(mustClean(dir)),
		func(ctx context.Context, progress Progress) (JobResult, error) {
			skipped, err := f.ImportSFTP(ctx, source, dir, progress)
			return JobResult{Skipped: skipped}, err
		})
}
