package api

import (
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/lostevo/gameserverpanel/daemon/internal/pelican"
	"github.com/lostevo/gameserverpanel/daemon/internal/server"
)

func TestImportContract(t *testing.T) {
	s, manager, dir := serversSetup(t)
	pelicanDir := filepath.Join(dir, "pelican")
	if err := os.MkdirAll(filepath.Join(pelicanDir, serverUUID), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(pelicanDir, serverUUID, "server.properties"), []byte("motd=Pelican\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	mover, err := pelican.New(pelican.Options{
		SourceDir: pelicanDir,
		StateDir:  filepath.Join(dir, "imports"),
		Lookup: func(uuid string) (pelican.Target, error) {
			instance, err := manager.Get(uuid)
			if err != nil {
				return nil, err
			}
			return instance, nil
		},
		UID: os.Getuid(),
		GID: os.Getgid(),
		Now: func() time.Time { return time.Date(2026, 12, 7, 18, 0, 0, 0, time.UTC) },
	})
	if err != nil {
		t.Fatal(err)
	}
	handler := s.Handler()
	path := "/api/servers/" + serverUUID

	expectError(t, send(t, handler, http.MethodGet, path+"/import", ""), http.StatusNotFound, "import_unavailable")
	s.opts.Imports = mover
	expectError(t, send(t, handler, http.MethodGet, path+"/import", ""), http.StatusNotFound, "server_not_found")
	if response := send(t, handler, http.MethodPut, path, serverConfig(t)); response.Code != http.StatusCreated {
		t.Fatalf("PUT: %d %s", response.Code, response.Body)
	}

	normalize := func(body string) []byte {
		return []byte(strings.ReplaceAll(body, pelicanDir, "/var/lib/pelican/volumes"))
	}
	response := send(t, handler, http.MethodGet, path+"/import", "")
	if response.Code != http.StatusOK {
		t.Fatalf("Status: %d %s", response.Code, response.Body)
	}
	compareContract(t, "import-status-none", normalize(response.Body.String()))

	expectError(t, send(t, handler, http.MethodPost, path+"/import", `{"direction":"later"}`), http.StatusBadRequest, "invalid_body")
	expectError(t, send(t, handler, http.MethodPost, path+"/import", `{"direction":"revert"}`), http.StatusConflict, "import_invalid_state")
	if response := send(t, handler, http.MethodPost, path+"/import", `{"direction":"import"}`); response.Code != http.StatusAccepted {
		t.Fatalf("Import: %d %s", response.Code, response.Body)
	}
	mover.Wait()
	response = send(t, handler, http.MethodGet, path+"/import", "")
	compareContract(t, "import-status-imported", normalize(response.Body.String()))
	instance, _ := manager.Get(serverUUID)
	if data, err := os.ReadFile(filepath.Join(instance.VolumePath(), "server.properties")); err != nil || string(data) != "motd=Pelican\n" {
		t.Fatalf("Datei nicht übernommen: %q %v", data, err)
	}

	// Abschluss: kein Rückweg mehr. Während eines Umzugs ruhen Start, Dateien und Löschen.
	if response := send(t, handler, http.MethodDelete, path+"/import", ""); response.Code != http.StatusNoContent {
		t.Fatalf("Abschluss: %d %s", response.Code, response.Body)
	}
	expectError(t, send(t, handler, http.MethodPost, path+"/import", `{"direction":"revert"}`), http.StatusConflict, "import_invalid_state")
	if err := instance.BeginImport(); err != nil {
		t.Fatal(err)
	}
	expectError(t, send(t, handler, http.MethodPost, path+"/power", `{"action":"start"}`), http.StatusConflict, "server_importing")
	expectError(t, send(t, handler, http.MethodGet, path+"/files/list?path=/", ""), http.StatusConflict, "server_importing")
	expectError(t, send(t, handler, http.MethodDelete, path, ""), http.StatusConflict, "server_importing")
	instance.EndImport()
	if response := send(t, handler, http.MethodDelete, path, ""); response.Code != http.StatusNoContent {
		t.Fatalf("DELETE: %d %s", response.Code, response.Body)
	}
	if _, err := manager.Get(serverUUID); err != server.ErrNotFound {
		t.Fatalf("Server noch vorhanden: %v", err)
	}
}
