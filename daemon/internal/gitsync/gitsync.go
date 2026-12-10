// Package gitsync holt GitHub-Repositories für Game-Server: Es ermittelt den aktuellen Commit eines Branches
// über das Git-HTTP-Protokoll (ohne git auf der Node) und lädt den Stand als tar.gz über die GitHub-API.
package gitsync

import (
	"bufio"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"time"
)

// Repo ist ein verbundenes Repository eines Servers (daemonGitRepoSchema in packages/shared).
type Repo struct {
	ID string `json:"id"`
	// Repository im Format "owner/name"
	Repository string `json:"repository"`
	// Branch oder Tag; leer = Standard-Branch des Repos
	Branch string `json:"branch"`
	// Path ist der Zielordner im Server-Verzeichnis (nie die Wurzel)
	Path string `json:"path"`
	// Source ist der Ordner im Repository, der übernommen wird; leer = das ganze Repository
	Source string `json:"source,omitempty"`
	// Token für private Repos (Fine-grained Token mit Lesezugriff); leer = öffentlich
	Token string `json:"token"`
	// Clean: Der Ordner spiegelt das Repo, andere Dateien darin werden entfernt
	Clean bool `json:"clean"`
}

var (
	repositoryPattern = regexp.MustCompile(`^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})/[A-Za-z0-9._-]{1,100}$`)
	branchPattern     = regexp.MustCompile(`^[A-Za-z0-9._/-]{1,255}$`)
	shaPattern        = regexp.MustCompile(`^[0-9a-f]{40}$`)
)

// Validate prüft die Felder, bevor sie in Adressen landen.
func (r Repo) Validate() error {
	switch {
	case r.ID == "" || len(r.ID) > 64:
		return errors.New("id: fehlt")
	case !repositoryPattern.MatchString(r.Repository) || strings.HasSuffix(r.Repository, ".git"):
		return fmt.Errorf("repository: owner/name erwartet, nicht %q", r.Repository)
	case r.Branch != "" && (!branchPattern.MatchString(r.Branch) || strings.Contains(r.Branch, "..") || strings.HasPrefix(r.Branch, "/")):
		return fmt.Errorf("branch: ungültig %q", r.Branch)
	case strings.TrimSpace(r.Path) == "" || strings.Trim(r.Path, "/") == "" || len(r.Path) > 255:
		return errors.New("path: Unterordner erwartet")
	case !validSource(r.Source):
		return fmt.Errorf("source: ungültiger Ordner %q", r.Source)
	case len(r.Token) > 512 || strings.ContainsAny(r.Token, " \r\n"):
		return errors.New("token: ungültig")
	}
	return nil
}

// Fehler mit Meldungen für die Konsole des Servers.
var (
	ErrNoAccess       = errors.New("Repository nicht gefunden oder kein Zugriff (Token prüfen)")
	ErrBranchNotFound = errors.New("Branch oder Tag nicht gefunden")
	ErrTooLarge       = errors.New("Repository ist zu groß")
)

// Client spricht mit GitHub; WebBase und APIBase sind für Tests austauschbar.
type Client struct {
	HTTP      *http.Client
	WebBase   string
	APIBase   string
	UserAgent string
	// MaxArchiveBytes begrenzt den Download (gepackt); 0 = 2 GiB
	MaxArchiveBytes int64
}

// New liefert einen Client für github.com.
func New(userAgent string) *Client {
	return &Client{
		HTTP:      &http.Client{Timeout: 10 * time.Minute},
		WebBase:   "https://github.com",
		APIBase:   "https://api.github.com",
		UserAgent: userAgent,
	}
}

const maxRefsBytes = 16 << 20

// Resolve liefert den Commit, auf den der Branch (oder Tag) gerade zeigt.
func (c *Client) Resolve(ctx context.Context, repo Repo) (string, error) {
	if err := repo.Validate(); err != nil {
		return "", err
	}
	request, err := http.NewRequestWithContext(ctx, http.MethodGet,
		fmt.Sprintf("%s/%s.git/info/refs?service=git-upload-pack", c.WebBase, repo.Repository), nil)
	if err != nil {
		return "", err
	}
	request.Header.Set("User-Agent", c.UserAgent)
	request.Header.Set("Git-Protocol", "version=1")
	if repo.Token != "" {
		request.Header.Set("Authorization", "Basic "+base64.StdEncoding.EncodeToString([]byte("x-access-token:"+repo.Token)))
	}
	response, err := c.HTTP.Do(request)
	if err != nil {
		return "", fmt.Errorf("GitHub nicht erreichbar: %w", err)
	}
	defer response.Body.Close()
	switch {
	case response.StatusCode == http.StatusUnauthorized || response.StatusCode == http.StatusForbidden ||
		response.StatusCode == http.StatusNotFound:
		return "", ErrNoAccess
	case response.StatusCode != http.StatusOK:
		return "", fmt.Errorf("GitHub antwortete mit HTTP %d", response.StatusCode)
	}
	refs, head, err := parseRefs(io.LimitReader(response.Body, maxRefsBytes))
	if err != nil {
		return "", err
	}
	if repo.Branch == "" {
		if sha, ok := refs[head]; ok && head != "" {
			return sha, nil
		}
		if sha, ok := refs["HEAD"]; ok {
			return sha, nil
		}
		return "", ErrBranchNotFound
	}
	for _, name := range []string{"refs/heads/" + repo.Branch, "refs/tags/" + repo.Branch + "^{}", "refs/tags/" + repo.Branch} {
		if sha, ok := refs[name]; ok {
			return sha, nil
		}
	}
	return "", ErrBranchNotFound
}

// parseRefs liest die Antwort von info/refs (pkt-line): Referenzen mit Commit und das Ziel von HEAD.
func parseRefs(body io.Reader) (map[string]string, string, error) {
	reader := bufio.NewReader(body)
	refs := map[string]string{}
	head := ""
	invalid := errors.New("unerwartete Antwort von GitHub")
	for {
		var size [4]byte
		if _, err := io.ReadFull(reader, size[:]); err != nil {
			if errors.Is(err, io.EOF) {
				return refs, head, nil
			}
			return nil, "", invalid
		}
		length, err := strconv.ParseUint(string(size[:]), 16, 16)
		if err != nil {
			return nil, "", invalid
		}
		if length == 0 {
			continue // flush-pkt
		}
		if length < 4 {
			return nil, "", invalid
		}
		line := make([]byte, length-4)
		if _, err := io.ReadFull(reader, line); err != nil {
			return nil, "", invalid
		}
		text := strings.TrimSuffix(string(line), "\n")
		if strings.HasPrefix(text, "#") {
			continue
		}
		ref, capabilities, _ := strings.Cut(text, "\x00")
		sha, name, ok := strings.Cut(ref, " ")
		if !ok || !shaPattern.MatchString(sha) {
			continue
		}
		refs[name] = sha
		for _, capability := range strings.Fields(capabilities) {
			if target, found := strings.CutPrefix(capability, "symref=HEAD:"); found {
				head = target
			}
		}
	}
}

// Download lädt den Stand eines Commits als tar.gz. Der Aufrufer schließt den Body.
func (c *Client) Download(ctx context.Context, repo Repo, sha string) (io.ReadCloser, error) {
	if err := repo.Validate(); err != nil {
		return nil, err
	}
	if !shaPattern.MatchString(sha) {
		return nil, errors.New("ungültiger Commit")
	}
	request, err := http.NewRequestWithContext(ctx, http.MethodGet,
		fmt.Sprintf("%s/repos/%s/tarball/%s", c.APIBase, repo.Repository, sha), nil)
	if err != nil {
		return nil, err
	}
	request.Header.Set("User-Agent", c.UserAgent)
	request.Header.Set("Accept", "application/vnd.github+json")
	request.Header.Set("X-GitHub-Api-Version", "2022-11-28")
	if repo.Token != "" {
		// Bei der Weiterleitung zu codeload.github.com entfernt Go den Header (anderer Host).
		request.Header.Set("Authorization", "Bearer "+repo.Token)
	}
	response, err := c.HTTP.Do(request)
	if err != nil {
		return nil, fmt.Errorf("GitHub nicht erreichbar: %w", err)
	}
	switch {
	case response.StatusCode == http.StatusUnauthorized || response.StatusCode == http.StatusNotFound:
		response.Body.Close()
		return nil, ErrNoAccess
	case response.StatusCode == http.StatusForbidden || response.StatusCode == http.StatusTooManyRequests:
		response.Body.Close()
		return nil, errors.New("GitHub-Limit erreicht; mit Token ist es deutlich höher")
	case response.StatusCode != http.StatusOK:
		response.Body.Close()
		return nil, fmt.Errorf("GitHub antwortete mit HTTP %d", response.StatusCode)
	}
	limit := c.MaxArchiveBytes
	if limit <= 0 {
		limit = 2 << 30
	}
	if response.ContentLength > limit {
		response.Body.Close()
		return nil, ErrTooLarge
	}
	return &limitedBody{
		reader: io.LimitReader(response.Body, limit+1), closer: response.Body, limit: limit, size: response.ContentLength,
	}, nil
}

// TreeSize ist der Umfang eines Commits laut GitHub: reguläre Dateien (ohne Symlinks und Submodule) im
// übernommenen Ordner und ihre Größe ungepackt.
type TreeSize struct {
	Files int64
	Bytes int64
}

// ErrTreeTruncated: GitHub liefert die Dateiliste sehr großer Repositories nur unvollständig.
var ErrTreeTruncated = errors.New("Dateiliste von GitHub unvollständig")

const maxTreeBytes = 64 << 20

// TreeSize fragt die Dateiliste eines Commits ab (eine Anfrage an die GitHub-API) und zählt die Dateien im
// übernommenen Ordner. Dient nur der Fortschrittsanzeige.
func (c *Client) TreeSize(ctx context.Context, repo Repo, sha string) (TreeSize, error) {
	if err := repo.Validate(); err != nil {
		return TreeSize{}, err
	}
	if !shaPattern.MatchString(sha) {
		return TreeSize{}, errors.New("ungültiger Commit")
	}
	request, err := http.NewRequestWithContext(ctx, http.MethodGet,
		fmt.Sprintf("%s/repos/%s/git/trees/%s?recursive=1", c.APIBase, repo.Repository, sha), nil)
	if err != nil {
		return TreeSize{}, err
	}
	request.Header.Set("User-Agent", c.UserAgent)
	request.Header.Set("Accept", "application/vnd.github+json")
	request.Header.Set("X-GitHub-Api-Version", "2022-11-28")
	if repo.Token != "" {
		request.Header.Set("Authorization", "Bearer "+repo.Token)
	}
	response, err := c.HTTP.Do(request)
	if err != nil {
		return TreeSize{}, fmt.Errorf("GitHub nicht erreichbar: %w", err)
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		return TreeSize{}, fmt.Errorf("GitHub antwortete mit HTTP %d", response.StatusCode)
	}
	var tree struct {
		Truncated bool `json:"truncated"`
		Tree      []struct {
			Path string `json:"path"`
			Mode string `json:"mode"`
			Type string `json:"type"`
			Size int64  `json:"size"`
		} `json:"tree"`
	}
	if err := json.NewDecoder(io.LimitReader(response.Body, maxTreeBytes)).Decode(&tree); err != nil {
		return TreeSize{}, errors.New("unerwartete Antwort von GitHub")
	}
	if tree.Truncated {
		return TreeSize{}, ErrTreeTruncated
	}
	var size TreeSize
	for _, entry := range tree.Tree {
		// 120000 = Symlink (wird beim Entpacken übergangen); Submodule haben den Typ "commit".
		if entry.Type != "blob" || entry.Mode == "120000" {
			continue
		}
		if repo.Source != "" && !strings.HasPrefix(entry.Path, repo.Source+"/") {
			continue
		}
		size.Files++
		size.Bytes += max(entry.Size, 0)
	}
	return size, nil
}

// Sized liefern Antworten von Download: Größe des Archivs in Byte, −1 wenn GitHub sie nicht nennt
// (codeload.github.com sendet meist ohne Content-Length).
type Sized interface {
	Size() int64
}

type limitedBody struct {
	reader io.Reader
	closer io.Closer
	limit  int64
	read   int64
	size   int64
}

func (b *limitedBody) Size() int64 { return b.size }

func (b *limitedBody) Read(p []byte) (int, error) {
	n, err := b.reader.Read(p)
	b.read += int64(n)
	if b.read > b.limit {
		return n, ErrTooLarge
	}
	return n, err
}

func (b *limitedBody) Close() error { return b.closer.Close() }

// validSource prüft den Ordner im Repository: leer oder ein relativer Pfad ohne "."/".."-Teile und Steuerzeichen.
func validSource(source string) bool {
	if source == "" {
		return true
	}
	if len(source) > 255 || strings.HasPrefix(source, "/") || strings.HasSuffix(source, "/") {
		return false
	}
	for _, part := range strings.Split(source, "/") {
		if part == "" || part == "." || part == ".." {
			return false
		}
	}
	for _, r := range source {
		if r < 0x20 || r == 0x7f || r == '\\' {
			return false
		}
	}
	return true
}
