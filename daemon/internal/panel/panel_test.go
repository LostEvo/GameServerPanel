package panel

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strconv"
	"testing"
)

func TestServersPagesAndReportInstall(t *testing.T) {
	var reported map[string]bool
	backend := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer abc.geheim" {
			w.WriteHeader(http.StatusUnauthorized)
			_, _ = io.WriteString(w, `{"error":"unauthorized","message":"Token ungültig"}`)
			return
		}
		switch {
		case r.Method == http.MethodGet && r.URL.Path == "/panel/api/remote/servers":
			page, _ := strconv.Atoi(r.URL.Query().Get("page"))
			_ = json.NewEncoder(w).Encode(map[string]any{
				"servers":    []map[string]any{{"uuid": "seite-" + strconv.Itoa(page)}},
				"page":       page,
				"totalPages": 3,
			})
		case r.Method == http.MethodPost && r.URL.Path == "/panel/api/remote/servers/abc/install":
			_ = json.NewDecoder(r.Body).Decode(&reported)
			w.WriteHeader(http.StatusNoContent)
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer backend.Close()

	client, err := New(backend.URL+"/panel/", "abc", "geheim", "test")
	if err != nil {
		t.Fatal(err)
	}
	servers, err := client.Servers(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if len(servers) != 3 || string(servers[2]) != `{"uuid":"seite-3"}` {
		t.Errorf("Seiten: %s", servers)
	}
	if err := client.ReportInstall(context.Background(), "abc", true, false); err != nil {
		t.Fatal(err)
	}
	if !reported["successful"] || reported["reinstall"] {
		t.Errorf("Meldung: %v", reported)
	}

	wrong, _ := New(backend.URL+"/panel", "abc", "falsch", "test")
	_, err = wrong.Servers(context.Background())
	if panelErr, ok := err.(*Error); !ok || panelErr.Status != http.StatusUnauthorized || panelErr.Message != "Token ungültig" {
		t.Errorf("Fehler: %v", err)
	}
}
