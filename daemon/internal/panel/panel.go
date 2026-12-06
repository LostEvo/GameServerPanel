// Package panel ist der Client des Daemons für die Remote-API des Panels (/api/remote/...).
package panel

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"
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
