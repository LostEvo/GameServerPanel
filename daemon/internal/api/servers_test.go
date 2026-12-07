package api

import (
	"bytes"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/lostevo/gameserverpanel/daemon/internal/server"
	"github.com/lostevo/gameserverpanel/daemon/internal/server/servertest"
)

const serverUUID = "9f1c2b7e-4d3a-4f5b-8c6d-1e2f3a4b5c6d"

// serverConfig ist eine Konfiguration, wie das Panel sie schickt; contract.test.ts prüft dieselbe Datei
// gegen daemonServerConfigSchema.
func serverConfig(t *testing.T) string {
	t.Helper()
	data, err := os.ReadFile(filepath.Join(contractDir, "server-config.json"))
	if err != nil {
		t.Fatal(err)
	}
	return string(data)
}

func serversHandler(t *testing.T) (http.Handler, *server.Manager) {
	t.Helper()
	s, manager, _ := serversSetup(t)
	return s.Handler(), manager
}

// serversSetup liefert den API-Server vor dem Erzeugen des Handlers, den Manager und das Datenverzeichnis.
func serversSetup(t *testing.T) (*Server, *server.Manager, string) {
	t.Helper()
	dir := t.TempDir()
	for _, sub := range []string{"servers", "volumes", "logs", "install"} {
		if err := os.MkdirAll(filepath.Join(dir, sub), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	manager := server.NewManager(&server.Env{
		Runtime:      servertest.NewRuntime(),
		Reporter:     servertest.NewReporter(),
		Logger:       slog.New(slog.NewTextHandler(io.Discard, nil)),
		VolumesDir:   filepath.Join(dir, "volumes"),
		LogsDir:      filepath.Join(dir, "logs"),
		InstallDir:   filepath.Join(dir, "install"),
		Network:      "gsp0",
		ContainerUID: os.Getuid(),
		ContainerGID: os.Getgid(),
		Timezone:     "Etc/UTC",
		PidsLimit:    512,
		TmpfsSizeMB:  100,
		StopTimeout:  time.Second,
		TermTimeout:  time.Second,
	}, filepath.Join(dir, "servers"))
	s := testServer(t, fakeDocker{})
	s.opts.Servers = manager
	return s, manager, dir
}

func send(t *testing.T, handler http.Handler, method, target, body string) *httptest.ResponseRecorder {
	t.Helper()
	request := httptest.NewRequest(method, target, strings.NewReader(body))
	request.Header.Set("Authorization", "Bearer "+testToken)
	recorder := httptest.NewRecorder()
	handler.ServeHTTP(recorder, request)
	return recorder
}

func expectError(t *testing.T, response *httptest.ResponseRecorder, status int, code string) {
	t.Helper()
	var body errorBody
	_ = json.Unmarshal(response.Body.Bytes(), &body)
	if response.Code != status || body.Error != code {
		t.Errorf("erwartet %d %s, bekam %d %s", status, code, response.Code, response.Body)
	}
}

func TestServerLifecycleContract(t *testing.T) {
	handler, manager := serversHandler(t)
	serverConfigJSON := serverConfig(t)
	path := "/api/servers/" + serverUUID

	expectError(t, send(t, handler, http.MethodGet, path, ""), http.StatusNotFound, "server_not_found")

	response := send(t, handler, http.MethodPut, path, serverConfigJSON)
	if response.Code != http.StatusCreated {
		t.Fatalf("PUT: %d %s", response.Code, response.Body)
	}
	compareContract(t, "server-state", response.Body.Bytes())
	// Ohne Ausgabe muss die Konsole eine leere Liste sein, nicht null (daemonServerDetailSchema).
	if body := send(t, handler, http.MethodGet, path, "").Body.String(); !strings.Contains(body, `"console":[]`) {
		t.Errorf("Konsole eines neuen Servers: %s", body)
	}
	if response := send(t, handler, http.MethodPut, path, serverConfigJSON); response.Code != http.StatusOK {
		t.Errorf("zweites PUT: %d", response.Code)
	}

	response = send(t, handler, http.MethodGet, "/api/servers", "")
	if response.Code != http.StatusOK {
		t.Fatalf("Liste: %d", response.Code)
	}
	compareContract(t, "server-list", response.Body.Bytes())

	if response := send(t, handler, http.MethodPost, path+"/power", `{"action":"start"}`); response.Code != http.StatusAccepted {
		t.Fatalf("start: %d %s", response.Code, response.Body)
	}
	instance, _ := manager.Get(serverUUID)
	deadline := time.Now().Add(5 * time.Second)
	for instance.Snapshot().State != server.StateRunning && time.Now().Before(deadline) {
		time.Sleep(5 * time.Millisecond)
	}
	expectError(t, send(t, handler, http.MethodPost, path+"/power", `{"action":"start"}`), http.StatusConflict, "server_running")
	if response := send(t, handler, http.MethodPost, path+"/commands", `{"command":"list"}`); response.Code != http.StatusNoContent {
		t.Errorf("Befehl: %d %s", response.Code, response.Body)
	}
	for !strings.Contains(strings.Join(instance.Console(10), "\n"), "> list") && time.Now().Before(deadline) {
		time.Sleep(5 * time.Millisecond)
	}
	response = send(t, handler, http.MethodGet, path, "")
	compareContract(t, "server-detail", response.Body.Bytes())

	if response := send(t, handler, http.MethodPost, path+"/power", `{"action":"stop"}`); response.Code != http.StatusAccepted {
		t.Errorf("stop: %d", response.Code)
	}
	for instance.Snapshot().State != server.StateOffline && time.Now().Before(deadline) {
		time.Sleep(5 * time.Millisecond)
	}
	expectError(t, send(t, handler, http.MethodPost, path+"/commands", `{"command":"list"}`), http.StatusConflict, "server_not_running")

	if response := send(t, handler, http.MethodPost, path+"/install", `{"reinstall":false}`); response.Code != http.StatusAccepted {
		t.Fatalf("install: %d %s", response.Code, response.Body)
	}
	for instance.Snapshot().Installing && time.Now().Before(deadline) {
		time.Sleep(5 * time.Millisecond)
	}
	response = send(t, handler, http.MethodGet, path+"/install-log", "")
	compareContract(t, "server-install-log", response.Body.Bytes())

	if response := send(t, handler, http.MethodDelete, path, ""); response.Code != http.StatusNoContent {
		t.Errorf("DELETE: %d %s", response.Code, response.Body)
	}
	expectError(t, send(t, handler, http.MethodDelete, path, ""), http.StatusNotFound, "server_not_found")
}

func TestServerRequestValidation(t *testing.T) {
	handler, _ := serversHandler(t)
	serverConfigJSON := serverConfig(t)
	path := "/api/servers/" + serverUUID
	expectError(t, send(t, handler, http.MethodPut, "/api/servers/0b8e7c1a-2f3d-4e5f-9a8b-7c6d5e4f3a2b", serverConfigJSON), http.StatusUnprocessableEntity, "invalid_config")
	expectError(t, send(t, handler, http.MethodPut, path, `{"uuid":"x"}`), http.StatusUnprocessableEntity, "invalid_config")
	expectError(t, send(t, handler, http.MethodPut, path, strings.Repeat("x", maxConfigBytes+1)), http.StatusRequestEntityTooLarge, "body_too_large")
	send(t, handler, http.MethodPut, path, serverConfigJSON)
	expectError(t, send(t, handler, http.MethodPost, path+"/power", `{"action":"explode"}`), http.StatusBadRequest, "invalid_body")
	expectError(t, send(t, handler, http.MethodPost, path+"/power", `{"action":"stop","x":1}`), http.StatusBadRequest, "invalid_body")
	expectError(t, send(t, handler, http.MethodPost, path+"/commands", `{"command":"a\nb"}`), http.StatusBadRequest, "invalid_body")
	expectError(t, send(t, handler, http.MethodPatch, path, ""), http.StatusMethodNotAllowed, "method_not_allowed")
	if allow := send(t, handler, http.MethodPatch, path, "").Header().Get("Allow"); allow != "DELETE, GET, HEAD, PUT" {
		t.Errorf("Allow: %q", allow)
	}

	request := httptest.NewRequest(http.MethodGet, "/api/servers", bytes.NewReader(nil))
	recorder := httptest.NewRecorder()
	handler.ServeHTTP(recorder, request)
	if recorder.Code != http.StatusUnauthorized {
		t.Errorf("ohne Token: %d", recorder.Code)
	}
}
