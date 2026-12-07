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

func TestKeysAndReportActivity(t *testing.T) {
	var events map[string][]Activity
	keysBody := `{"keys":[{"kid":"a1","publicKey":"11qYAYKxCrfVS_7TyWQHOg7hcvPapiMlrwIaaPcHURo"}]}`
	backend := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.Method == http.MethodGet && r.URL.Path == "/api/remote/keys":
			_, _ = io.WriteString(w, keysBody)
		case r.Method == http.MethodPost && r.URL.Path == "/api/remote/activity":
			_ = json.NewDecoder(r.Body).Decode(&events)
			w.WriteHeader(http.StatusNoContent)
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer backend.Close()
	client, _ := New(backend.URL, "abc", "geheim", "test")
	keys, err := client.Keys(context.Background())
	if err != nil || len(keys["a1"]) != 32 {
		t.Fatalf("Schlüssel: %v %v", keys, err)
	}
	err = client.ReportActivity(context.Background(), []Activity{{Event: "server:console.command", Server: "s", User: "u", Properties: map[string]string{"command": "list"}}})
	if err != nil || len(events["events"]) != 1 || events["events"][0].Properties["command"] != "list" {
		t.Errorf("Aktivität: %v %v", events, err)
	}
	keysBody = `{"keys":[{"kid":"a1","publicKey":"kurz"}]}`
	if _, err := client.Keys(context.Background()); err == nil {
		t.Error("ungültiger Schlüssel wurde angenommen")
	}
}
