package api

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/lostevo/gameserverpanel/daemon/internal/backup"
	"github.com/lostevo/gameserverpanel/daemon/internal/panel"
	"github.com/lostevo/gameserverpanel/daemon/internal/token"
)

const testBackupUUID = "0b6f2d4e-8a1c-4e3b-9d5f-7a2c1e0b4d6f"

// fakeBackupPanel spielt die Rolle des Panels für /api/remote/backups.
type fakeBackupPanel struct {
	mu       sync.Mutex
	details  map[string]backup.Details
	results  chan backup.Result
	restores chan backup.RestoreResult
}

func (p *fakeBackupPanel) BackupDetails(_ context.Context, uuid string) (backup.Details, error) {
	p.mu.Lock()
	defer p.mu.Unlock()
	details, ok := p.details[uuid]
	if !ok {
		return backup.Details{}, &panel.Error{Status: http.StatusNotFound, Message: "not_found"}
	}
	return details, nil
}

func (p *fakeBackupPanel) ReportBackup(_ context.Context, uuid string, result backup.Result) error {
	p.mu.Lock()
	details := p.details[uuid]
	details.Checksum = result.Checksum
	p.details[uuid] = details
	p.mu.Unlock()
	p.results <- result
	return nil
}

func (p *fakeBackupPanel) ReportRestore(_ context.Context, _ string, result backup.RestoreResult) error {
	p.restores <- result
	return nil
}

func (p *fakeBackupPanel) ReportBackupTarget(context.Context, string, map[string]string) error {
	return nil
}

func waitFor[T any](t *testing.T, ch chan T) T {
	t.Helper()
	select {
	case value := <-ch:
		return value
	case <-time.After(10 * time.Second):
		t.Fatal("keine Meldung an das Panel")
		var zero T
		return zero
	}
}

func TestBackupCreateDownloadRestoreDelete(t *testing.T) {
	f := newFileFixture(t)
	localDir := filepath.Join(t.TempDir(), "backups")
	fake := &fakeBackupPanel{
		details: map[string]backup.Details{
			testBackupUUID: {
				UUID: testBackupUUID, Server: serverUUID, Ignore: []string{"*.log"},
				Target: backup.Target{Type: backup.TypeLocal},
			},
		},
		results:  make(chan backup.Result, 1),
		restores: make(chan backup.RestoreResult, 1),
	}
	manager := backup.New(backup.Options{
		Panel: fake, Servers: f.manager, LocalDir: localDir, RetryDelay: time.Millisecond,
		Logger: slog.New(slog.NewTextHandler(io.Discard, nil)),
	})
	t.Cleanup(manager.Shutdown)
	f.server.opts.Backups = manager
	f.handler = f.server.Handler()
	f.write(t, "server.cfg", "hostname original")
	f.write(t, "logs/latest.log", "nicht sichern")

	base := "/api/servers/" + serverUUID + "/backups"
	expectError(t, send(t, f.handler, http.MethodPost, base, `{"backup":"kaputt"}`), http.StatusBadRequest, "invalid_body")
	expectError(t, send(t, f.handler, http.MethodPost, base, `{"backup":"11111111-2222-4333-8444-555555555555"}`),
		http.StatusNotFound, "backup_not_found")

	response := send(t, f.handler, http.MethodPost, base, `{"backup":"`+testBackupUUID+`"}`)
	if response.Code != http.StatusAccepted {
		t.Fatalf("Anlegen: %d %s", response.Code, response.Body)
	}
	result := waitFor(t, fake.results)
	if !result.Successful || !strings.HasPrefix(result.Checksum, "sha256:") || result.Bytes <= 0 {
		t.Fatalf("Ergebnis: %+v", result)
	}
	info, err := os.Stat(filepath.Join(localDir, testBackupUUID+".tar.gz"))
	if err != nil || info.Size() != result.Bytes {
		t.Fatalf("lokales Backup: %v, %+v", err, info)
	}
	jobs := send(t, f.handler, http.MethodGet, base, "")
	if jobs.Code != http.StatusOK || !strings.Contains(jobs.Body.String(), `"jobs":[]`) {
		t.Fatalf("Aufträge: %d %s", jobs.Code, jobs.Body)
	}

	// Herunterladen nur mit Einmal-Token für genau dieses Backup und mit backup.download
	download := base + "/" + testBackupUUID + "/download?token="
	wrongPurpose := f.fileToken(t, token.PurposeDownload, "user3", testBackupUUID, []string{"backup.download"})
	expectError(t, f.browser(t, http.MethodGet, download+wrongPurpose, "", "", nil), http.StatusUnauthorized, "token_invalid")
	noPermission := f.fileToken(t, token.PurposeBackup, "user3", testBackupUUID, []string{"backup.read"})
	expectError(t, f.browser(t, http.MethodGet, download+noPermission, "", "", nil), http.StatusForbidden, "permission_denied")
	valid := f.fileToken(t, token.PurposeBackup, "user3", testBackupUUID, []string{"backup.read", "backup.download"})
	got := f.browser(t, http.MethodGet, download+valid, "", "", nil)
	if got.Code != http.StatusOK || int64(got.Body.Len()) != result.Bytes || got.Header().Get("Content-Type") != "application/gzip" {
		t.Fatalf("Download: %d, %d Byte, %s", got.Code, got.Body.Len(), got.Header().Get("Content-Type"))
	}
	expectError(t, f.browser(t, http.MethodGet, download+valid, "", "", nil), http.StatusUnauthorized, "token_invalid")

	// Zurückspielen mit truncate: neue Dateien verschwinden, alte kommen zurück
	f.write(t, "server.cfg", "geändert")
	f.write(t, "neu.txt", "weg damit")
	restore := base + "/" + testBackupUUID + "/restore"
	if response := send(t, f.handler, http.MethodPost, restore, `{"truncate":true}`); response.Code != http.StatusAccepted {
		t.Fatalf("Wiederherstellen: %d %s", response.Code, response.Body)
	}
	if restored := waitFor(t, fake.restores); !restored.Successful {
		t.Fatalf("Wiederherstellung: %+v", restored)
	}
	if got := f.read(t, "server.cfg"); got != "hostname original" {
		t.Fatalf("server.cfg = %q", got)
	}
	for _, name := range []string{"neu.txt", "logs/latest.log"} {
		if _, err := os.Stat(filepath.Join(f.volume, name)); !errors.Is(err, os.ErrNotExist) {
			t.Fatalf("%s sollte fehlen: %v", name, err)
		}
	}
	instance, _ := f.manager.Get(serverUUID)
	if instance.Restoring() {
		t.Fatal("Sperre nach dem Zurückspielen nicht aufgehoben")
	}
	var state map[string]any
	_ = json.Unmarshal(send(t, f.handler, http.MethodGet, "/api/servers/"+serverUUID, "").Body.Bytes(), &state)
	if state["restoring"] != false {
		t.Fatalf("Zustand: %v", state["restoring"])
	}

	if response := send(t, f.handler, http.MethodDelete, base+"/"+testBackupUUID, ""); response.Code != http.StatusNoContent {
		t.Fatalf("Löschen: %d %s", response.Code, response.Body)
	}
	if _, err := os.Stat(filepath.Join(localDir, testBackupUUID+".tar.gz")); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("Backup sollte gelöscht sein: %v", err)
	}
	// Ein gelöschtes Backup lässt sich nicht mehr zurückspielen
	if response := send(t, f.handler, http.MethodPost, restore, `{}`); response.Code != http.StatusAccepted {
		t.Fatalf("Wiederherstellen ohne Datei: %d %s", response.Code, response.Body)
	}
	if restored := waitFor(t, fake.restores); restored.Successful || restored.Error == "" {
		t.Fatalf("fehlendes Backup: %+v", restored)
	}
}

func TestBackupStoreRejectsUnsafeOptions(t *testing.T) {
	ctx := context.Background()
	if _, err := backup.Open(ctx, backup.Target{Type: "local-disk"}, t.TempDir()); err == nil {
		t.Fatal("unbekannter Typ angenommen")
	}
	for _, key := range []string{"ssh", "key_file", "Bad-Key"} {
		target := backup.Target{Type: backup.TypeSFTP, Path: "backups", Params: map[string]string{"host": "127.0.0.1", key: "x"}}
		if _, err := backup.Open(ctx, target, t.TempDir()); err == nil || !strings.Contains(err.Error(), "nicht erlaubt") {
			t.Fatalf("Option %s: %v", key, err)
		}
	}
}

// TestBackupContract schreibt, was der Daemon dem Panel zu Backups schickt (Aufträge und Meldungen).
func TestBackupContract(t *testing.T) {
	started := time.Date(2026, 12, 8, 10, 0, 0, 0, time.UTC)
	jobs, _ := json.Marshal(map[string]any{"jobs": []backup.JobStatus{{
		Backup: testBackupUUID, Kind: backup.KindCreate, Done: 1048576, Total: 4194304, StartedAt: started,
	}}})
	compareContract(t, "backup-jobs", jobs)
	result, _ := json.Marshal(backup.Result{
		Successful: true, Checksum: "sha256:" + strings.Repeat("ab", 32), Bytes: 2048,
		Params: map[string]string{"token": `{"access_token":"neu","token_type":"Bearer","refresh_token":"r","expiry":"2026-12-08T11:00:00Z"}`},
	})
	compareContract(t, "backup-result", result)
	failed, _ := json.Marshal(backup.Result{Successful: false, Error: "Ziel nicht erreichbar"})
	compareContract(t, "backup-result-failed", failed)
	restored, _ := json.Marshal(backup.RestoreResult{Successful: true, Skipped: 1})
	compareContract(t, "backup-restore-result", restored)
}
