// Package panel ist der Client des Daemons für die Remote-API des Panels (/api/remote/...).
package panel

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/lostevo/gameserverpanel/daemon/internal/backup"
	"github.com/lostevo/gameserverpanel/daemon/internal/server"
	"github.com/lostevo/gameserverpanel/daemon/internal/token"
	"github.com/lostevo/gameserverpanel/daemon/internal/transfer"
)

const (
	maxResponseBytes = 16 << 20
	maxPages         = 1000
	userAgent        = "gsp-daemon"
)

// Client spricht mit dem Panel und meldet sich mit dem Token der Node an.
type Client struct {
	base    *url.URL
	token   string
	version string
	http    *http.Client
}

// New erzeugt den Client. panelURL ist die Basisadresse des Panels.
func New(panelURL, tokenID, token, version string) (*Client, error) {
	base, err := url.Parse(strings.TrimRight(panelURL, "/"))
	if err != nil {
		return nil, fmt.Errorf("panel_url ungültig: %w", err)
	}
	return &Client{
		base:    base,
		token:   tokenID + "." + token,
		version: version,
		http:    &http.Client{Timeout: 30 * time.Second},
	}, nil
}

// Error ist eine Fehlerantwort des Panels.
type Error struct {
	Status  int
	Message string
}

func (e *Error) Error() string {
	return fmt.Sprintf("Panel antwortet mit HTTP %d: %s", e.Status, e.Message)
}

func (c *Client) do(ctx context.Context, method, path string, query url.Values, body any, target any) error {
	endpoint := c.base.JoinPath(path)
	endpoint.RawQuery = query.Encode()
	var reader io.Reader
	if body != nil {
		data, err := json.Marshal(body)
		if err != nil {
			return err
		}
		reader = bytes.NewReader(data)
	}
	request, err := http.NewRequestWithContext(ctx, method, endpoint.String(), reader)
	if err != nil {
		return err
	}
	request.Header.Set("Authorization", "Bearer "+c.token)
	request.Header.Set("Accept", "application/json")
	request.Header.Set("User-Agent", userAgent+"/"+c.version)
	if body != nil {
		request.Header.Set("Content-Type", "application/json")
	}
	response, err := c.http.Do(request)
	if err != nil {
		return err
	}
	defer response.Body.Close()
	data, err := io.ReadAll(io.LimitReader(response.Body, maxResponseBytes+1))
	if err != nil {
		return err
	}
	if len(data) > maxResponseBytes {
		return errors.New("Antwort des Panels ist zu groß")
	}
	if response.StatusCode < 200 || response.StatusCode > 299 {
		var failure struct {
			Message string `json:"message"`
			Error   string `json:"error"`
		}
		message := http.StatusText(response.StatusCode)
		if json.Unmarshal(data, &failure) == nil {
			if failure.Message != "" {
				message = failure.Message
			} else if failure.Error != "" {
				message = failure.Error
			}
		}
		return &Error{Status: response.StatusCode, Message: message}
	}
	if target == nil {
		return nil
	}
	if err := json.Unmarshal(data, target); err != nil {
		return fmt.Errorf("Antwort des Panels unlesbar: %w", err)
	}
	return nil
}

type serverPage struct {
	Servers    []json.RawMessage `json:"servers"`
	Page       int               `json:"page"`
	TotalPages int               `json:"totalPages"`
}

// Servers lädt die Konfigurationen aller Server dieser Node, Seite für Seite.
func (c *Client) Servers(ctx context.Context) ([]json.RawMessage, error) {
	var all []json.RawMessage
	for page := 1; page <= maxPages; page++ {
		var result serverPage
		if err := c.do(ctx, http.MethodGet, "/api/remote/servers", url.Values{"page": {strconv.Itoa(page)}}, nil, &result); err != nil {
			return nil, err
		}
		all = append(all, result.Servers...)
		if page >= result.TotalPages || len(result.Servers) == 0 {
			return all, nil
		}
	}
	return nil, errors.New("zu viele Seiten in der Server-Liste des Panels")
}

// ReportInstall meldet das Ergebnis einer Installation.
func (c *Client) ReportInstall(ctx context.Context, uuid string, successful, reinstall bool) error {
	body := map[string]bool{"successful": successful, "reinstall": reinstall}
	return c.do(ctx, http.MethodPost, "/api/remote/servers/"+url.PathEscape(uuid)+"/install", nil, body, nil)
}

type keyList struct {
	Keys []struct {
		ID        string `json:"kid"`
		PublicKey string `json:"publicKey"`
	} `json:"keys"`
}

// ReportCrash meldet einen Absturz eines Servers.
func (c *Client) ReportCrash(ctx context.Context, uuid string, crash server.Crash) error {
	return c.do(ctx, http.MethodPost, "/api/remote/servers/"+url.PathEscape(uuid)+"/crash", nil, crash, nil)
}

// ReportGit meldet das Ergebnis des GitHub-Abgleichs vor einem Start (remoteGitSyncSchema in packages/shared).
func (c *Client) ReportGit(ctx context.Context, uuid string, results []server.GitResult) error {
	body := struct {
		Results []server.GitResult `json:"results"`
	}{results}
	return c.do(ctx, http.MethodPost, "/api/remote/servers/"+url.PathEscape(uuid)+"/git", nil, body, nil)
}

// DaemonFile lädt eine Datei für das Update des Daemons (GET /api/remote/daemon/files/{name}).
func (c *Client) DaemonFile(ctx context.Context, name string) (io.ReadCloser, error) {
	endpoint := c.base.JoinPath("/api/remote/daemon/files", name)
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint.String(), nil)
	if err != nil {
		return nil, err
	}
	request.Header.Set("Authorization", "Bearer "+c.token)
	request.Header.Set("User-Agent", userAgent+"/"+c.version)
	// Ohne Gesamt-Timeout: Die Binary ist groß, ctx begrenzt den Download.
	client := &http.Client{Transport: c.http.Transport}
	response, err := client.Do(request)
	if err != nil {
		return nil, err
	}
	if response.StatusCode != http.StatusOK {
		response.Body.Close()
		return nil, &Error{Status: response.StatusCode, Message: http.StatusText(response.StatusCode)}
	}
	return response.Body, nil
}

// Keys lädt die öffentlichen Schlüssel, mit denen das Panel Tokens für Browser signiert.
func (c *Client) Keys(ctx context.Context) (map[string]ed25519.PublicKey, error) {
	var list keyList
	if err := c.do(ctx, http.MethodGet, "/api/remote/keys", nil, nil, &list); err != nil {
		return nil, err
	}
	keys := make(map[string]ed25519.PublicKey, len(list.Keys))
	for _, entry := range list.Keys {
		key, err := token.ParsePublicKey(entry.PublicKey)
		if err != nil || entry.ID == "" {
			return nil, fmt.Errorf("Schlüssel %q des Panels ungültig", entry.ID)
		}
		keys[entry.ID] = key
	}
	return keys, nil
}

// Activity ist ein Eintrag für das Aktivitätsprotokoll des Panels (remoteActivitySchema in packages/shared).
type Activity struct {
	Event      string            `json:"event"`
	Server     string            `json:"server"`
	User       string            `json:"user"`
	IP         string            `json:"ip"`
	At         time.Time         `json:"at"`
	Properties map[string]string `json:"properties"`
}

// ReportActivity schickt Einträge für das Aktivitätsprotokoll.
func (c *Client) ReportActivity(ctx context.Context, events []Activity) error {
	return c.do(ctx, http.MethodPost, "/api/remote/activity", nil, map[string][]Activity{"events": events}, nil)
}

// SFTPAuthRequest fragt das Panel, ob eine SFTP-Anmeldung gültig ist (sftpAuthRequestSchema).
type SFTPAuthRequest struct {
	// Type ist "password" oder "public_key".
	Type string `json:"type"`
	// Username hat die Form "<benutzername>.<shortId>".
	Username string `json:"username"`
	Password string `json:"password,omitempty"`
	// PublicKey im authorized_keys-Format, z. B. "ssh-ed25519 AAAA…".
	PublicKey string `json:"publicKey,omitempty"`
	IP        string `json:"ip"`
}

// SFTPAuthResult nennt Server, Nutzer und Rechte einer gültigen Anmeldung (sftpAuthResponseSchema).
type SFTPAuthResult struct {
	Server      string   `json:"server"`
	User        string   `json:"user"`
	Permissions []string `json:"permissions"`
}

// SFTPAuth prüft Zugangsdaten beim Panel. Ungültige Zugangsdaten ergeben einen *Error mit Status 403.
func (c *Client) SFTPAuth(ctx context.Context, request SFTPAuthRequest) (SFTPAuthResult, error) {
	var result SFTPAuthResult
	err := c.do(ctx, http.MethodPost, "/api/remote/sftp/auth", nil, request, &result)
	return result, err
}

// BackupDetails lädt Server, Ziel und Ausschlüsse eines Backups. Das Ziel enthält Zugangsdaten und wird
// nirgends gespeichert.
func (c *Client) BackupDetails(ctx context.Context, uuid string) (backup.Details, error) {
	var details backup.Details
	err := c.do(ctx, http.MethodGet, "/api/remote/backups/"+url.PathEscape(uuid), nil, nil, &details)
	return details, err
}

// ReportBackup meldet das Ergebnis eines Backups.
func (c *Client) ReportBackup(ctx context.Context, uuid string, result backup.Result) error {
	return c.do(ctx, http.MethodPost, "/api/remote/backups/"+url.PathEscape(uuid), nil, result, nil)
}

// ReportRestore meldet das Ergebnis einer Wiederherstellung.
func (c *Client) ReportRestore(ctx context.Context, uuid string, result backup.RestoreResult) error {
	return c.do(ctx, http.MethodPost, "/api/remote/backups/"+url.PathEscape(uuid)+"/restore", nil, result, nil)
}

// ReportBackupTarget meldet erneuerte Zugangsdaten (OAuth-Tokens) des Ziels eines Backups.
func (c *Client) ReportBackupTarget(ctx context.Context, uuid string, params map[string]string) error {
	body := map[string]map[string]string{"params": params}
	return c.do(ctx, http.MethodPost, "/api/remote/backups/"+url.PathEscape(uuid)+"/target", nil, body, nil)
}

// ReportTransfer meldet das Ergebnis eines Transfers (Ziel: Erfolg oder Fehler, Quelle: nur Fehler).
func (c *Client) ReportTransfer(ctx context.Context, uuid string, result transfer.Result) error {
	return c.do(ctx, http.MethodPost, "/api/remote/servers/"+url.PathEscape(uuid)+"/transfer", nil, result, nil)
}
