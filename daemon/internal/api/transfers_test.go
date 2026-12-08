package api

import (
	"context"
	"crypto/ed25519"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/lostevo/gameserverpanel/daemon/internal/server"
	"github.com/lostevo/gameserverpanel/daemon/internal/token"
	"github.com/lostevo/gameserverpanel/daemon/internal/transfer"
)

// fakeTransferPanel nimmt die Meldungen beider Nodes an (POST /api/remote/servers/{uuid}/transfer).
type fakeTransferPanel struct {
	name    string
	results chan transfer.Result
}

func (p *fakeTransferPanel) ReportTransfer(_ context.Context, uuid string, result transfer.Result) error {
	if uuid != serverUUID {
		return fmt.Errorf("unerwartete UUID %s", uuid)
	}
	p.results <- result
	return nil
}

type transferNode struct {
	api     *Server
	handler http.Handler
	http    *httptest.Server
	manager *server.Manager
	panel   *fakeTransferPanel
	backups string
	state   string
}

func newTransferManager(t *testing.T, name string, s *Server, manager *server.Manager, dataDir string) (*transfer.Manager, *fakeTransferPanel, string, string) {
	t.Helper()
	fake := &fakeTransferPanel{name: name, results: make(chan transfer.Result, 4)}
	backups := filepath.Join(dataDir, "backups")
	state := filepath.Join(dataDir, "transfers")
	transfers, err := transfer.New(transfer.Options{
		Panel: fake, Servers: manager, StateDir: state, BackupsDir: backups,
		VolumesDir: filepath.Join(dataDir, "volumes"), RetryDelay: time.Millisecond,
		Logger: slog.New(slog.NewTextHandler(io.Discard, nil)),
	})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(transfers.Shutdown)
	s.opts.Transfers = transfers
	return transfers, fake, backups, state
}

// newTargetNode ist eine zweite Node mit eigener Datenablage, die Tokens desselben Panels annimmt.
func newTargetNode(t *testing.T, key ed25519.PrivateKey) *transferNode {
	t.Helper()
	s, manager, dir := serversSetup(t)
	public := key.Public().(ed25519.PublicKey)
	s.opts.Tokens = token.NewVerifier(testNodeUUID, func(context.Context) (map[string]ed25519.PublicKey, error) {
		return map[string]ed25519.PublicKey{"k1": public}, nil
	}, time.Now)
	_, fake, backups, state := newTransferManager(t, "target", s, manager, dir)
	handler := s.Handler()
	httpServer := httptest.NewServer(handler)
	t.Cleanup(httpServer.Close)
	return &transferNode{api: s, handler: handler, http: httpServer, manager: manager, panel: fake, backups: backups, state: state}
}

func transferToken(t *testing.T, key ed25519.PrivateKey, id string) string {
	t.Helper()
	head, _ := json.Marshal(map[string]string{"alg": "EdDSA", "typ": "JWT", "kid": "k1"})
	now := time.Now()
	claims, _ := json.Marshal(token.Claims{
		Issuer: panelOrigin, Subject: "admin1", Audience: testNodeUUID, ServerUUID: serverUUID,
		Permissions: []string{}, ID: id, IssuedAt: now.Unix(), ExpiresAt: now.Add(15 * time.Minute).Unix(),
		Purpose: token.PurposeTransfer,
	})
	input := base64.RawURLEncoding.EncodeToString(head) + "." + base64.RawURLEncoding.EncodeToString(claims)
	return input + "." + base64.RawURLEncoding.EncodeToString(ed25519.Sign(key, []byte(input)))
}

func transferStatus(t *testing.T, handler http.Handler) transfer.Status {
	t.Helper()
	response := send(t, handler, http.MethodGet, "/api/servers/"+serverUUID+"/transfer", "")
	if response.Code != http.StatusOK {
		t.Fatalf("Status: %d %s", response.Code, response.Body)
	}
	return decode[transfer.Status](t, response)
}

func waitForState(t *testing.T, handler http.Handler, state string) transfer.Status {
	t.Helper()
	deadline := time.Now().Add(10 * time.Second)
	for {
		status := transferStatus(t, handler)
		if status.State == state {
			return status
		}
		if time.Now().After(deadline) {
			t.Fatalf("Zustand %s nicht erreicht: %+v", state, status)
		}
		time.Sleep(10 * time.Millisecond)
	}
}

const (
	transferBackupUUID  = "5e0c3a1b-7d2f-4c8e-9b6a-1f3e5d7c9a2b"
	transferMissingUUID = "6f1d4b2c-8e3a-4d9f-8c7b-2a4f6e8d0b3c"
)

func TestTransferBetweenNodes(t *testing.T) {
	source := newFileFixture(t)
	_, sourcePanel, sourceBackups, sourceState := newTransferManager(t, "source", source.server, source.manager, filepath.Dir(filepath.Dir(source.volume)))
	source.handler = source.server.Handler()
	source.write(t, "server.cfg", "hostname umzug")
	source.write(t, "maps/de_dust2.bsp", strings.Repeat("karte", 10_000))
	if err := os.Symlink("server.cfg", filepath.Join(source.volume, "link.cfg")); err != nil {
		t.Fatal(err)
	}
	backupContent := []byte("lokales Backup")
	if err := os.WriteFile(filepath.Join(sourceBackups, transferBackupUUID+".tar.gz"), backupContent, 0o600); err != nil {
		t.Fatal(err)
	}
	target := newTargetNode(t, source.key)
	archiveURL := target.http.URL + "/api/transfers/" + serverUUID + "/archive"
	sendBody := func(tokenID string) string {
		body, _ := json.Marshal(transfer.SendRequest{
			URL: archiveURL, Token: transferToken(t, source.key, tokenID),
			Backups: []string{transferBackupUUID, transferMissingUUID},
		})
		return string(body)
	}
	base := "/api/servers/" + serverUUID + "/transfer"

	// Ohne vorbereitetes Ziel lehnt das Ziel ab; die Quelle meldet das und gibt den Server frei
	if response := send(t, source.handler, http.MethodPost, base, sendBody("t1")); response.Code != http.StatusAccepted {
		t.Fatalf("Senden: %d %s", response.Code, response.Body)
	}
	if result := waitFor(t, sourcePanel.results); result.Successful || !strings.Contains(result.Error, "Ziel-Node lehnt ab (HTTP 404)") {
		t.Fatalf("Meldung der Quelle: %+v", result)
	}
	waitForState(t, source.handler, transfer.StateNone)
	instance, _ := source.manager.Get(serverUUID)
	if instance.Transferring() {
		t.Fatal("Server nach gescheitertem Transfer noch gesperrt")
	}

	// Ungültige Aufträge
	expectError(t, send(t, source.handler, http.MethodPost, base, `{"url":"ftp://x/api/transfers/`+serverUUID+`/archive","token":"a","backups":[]}`),
		http.StatusBadRequest, "invalid_body")
	expectError(t, send(t, source.handler, http.MethodPost, base, `{"url":"https://x/api/transfers/anderer/archive","token":"a","backups":[]}`),
		http.StatusBadRequest, "invalid_body")

	// Ziel vorbereiten: leer, gesperrt; ein zweites Mal geht nicht
	prepare := send(t, target.handler, http.MethodPost, "/api/transfers", serverConfig(t))
	if prepare.Code != http.StatusCreated || !strings.Contains(prepare.Body.String(), `"transferring":true`) {
		t.Fatalf("Vorbereiten: %d %s", prepare.Code, prepare.Body)
	}
	expectError(t, send(t, target.handler, http.MethodPost, "/api/transfers", serverConfig(t)), http.StatusConflict, "transfer_running")
	if status := transferStatus(t, target.handler); status.State != transfer.StatePrepared || status.Direction != transfer.DirectionIncoming {
		t.Fatalf("Ziel: %+v", status)
	}
	targetInstance, _ := target.manager.Get(serverUUID)
	if err := targetInstance.Start(); !errors.Is(err, server.ErrTransferring) {
		t.Fatalf("Start auf dem Ziel während des Transfers: %v", err)
	}
	expectError(t, send(t, target.handler, http.MethodGet, "/api/servers/"+serverUUID+"/files/list?path=/", ""), http.StatusConflict, "server_transferring")

	// Fremde Tokens nimmt das Ziel nicht an
	foreign := httptest.NewRequest(http.MethodPost, "/api/transfers/"+serverUUID+"/archive", strings.NewReader(""))
	foreign.Header.Set("Authorization", "Bearer "+testToken)
	recorder := httptest.NewRecorder()
	target.handler.ServeHTTP(recorder, foreign)
	expectError(t, recorder, http.StatusUnauthorized, "token_invalid")

	if response := send(t, source.handler, http.MethodPost, base, sendBody("t2")); response.Code != http.StatusAccepted {
		t.Fatalf("Senden: %d %s", response.Code, response.Body)
	}
	if result := waitFor(t, target.panel.results); !result.Successful {
		t.Fatalf("Meldung des Ziels: %+v", result)
	}
	sent := waitForState(t, source.handler, transfer.StateSent)
	if sent.Direction != transfer.DirectionOutgoing || sent.Done == 0 {
		t.Fatalf("Quelle: %+v", sent)
	}
	select {
	case result := <-sourcePanel.results:
		t.Fatalf("Quelle meldet trotz Erfolg: %+v", result)
	default:
	}

	// Dateien und Backup liegen auf dem Ziel, der Server ist dort frei
	targetVolume := targetInstance.VolumePath()
	if data, err := os.ReadFile(filepath.Join(targetVolume, "server.cfg")); err != nil || string(data) != "hostname umzug" {
		t.Fatalf("server.cfg auf dem Ziel: %q %v", data, err)
	}
	if info, err := os.Stat(filepath.Join(targetVolume, "maps", "de_dust2.bsp")); err != nil || info.Size() != 50_000 {
		t.Fatalf("Karte auf dem Ziel: %v %v", info, err)
	}
	if data, err := os.ReadFile(filepath.Join(target.backups, transferBackupUUID+".tar.gz")); err != nil || string(data) != string(backupContent) {
		t.Fatalf("Backup auf dem Ziel: %q %v", data, err)
	}
	if status := transferStatus(t, target.handler); status.State != transfer.StateNone {
		t.Fatalf("Ziel nach Erfolg: %+v", status)
	}
	if targetInstance.Transferring() {
		t.Fatal("Server auf dem Ziel noch gesperrt")
	}
	if entries, _ := os.ReadDir(target.state); len(entries) != 0 {
		t.Fatalf("Zustand auf dem Ziel nicht aufgeräumt: %v", entries)
	}

	// Die Quelle bleibt gesperrt, auch nach einem Neustart des Daemons, bis das Panel sie löscht
	if err := instance.Start(); !errors.Is(err, server.ErrTransferring) {
		t.Fatalf("Start auf der Quelle nach dem Senden: %v", err)
	}
	if _, err := os.Stat(filepath.Join(sourceState, serverUUID+".json")); err != nil {
		t.Fatalf("Zustand der Quelle nicht gespeichert: %v", err)
	}
	instance.EndTransfer()
	restarted, err := transfer.New(transfer.Options{
		Panel: sourcePanel, Servers: source.manager, StateDir: sourceState, BackupsDir: sourceBackups,
		VolumesDir: filepath.Dir(source.volume), Logger: slog.New(slog.NewTextHandler(io.Discard, nil)),
	})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(restarted.Shutdown)
	restarted.Recover()
	if !instance.Transferring() || restarted.Status(serverUUID).State != transfer.StateSent {
		t.Fatalf("Nach Neustart: gesperrt=%v, %+v", instance.Transferring(), restarted.Status(serverUUID))
	}
	source.server.opts.Transfers = restarted
	source.handler = source.server.Handler()

	// Löschen räumt Server, übertragene Backups und Zustand auf der Quelle ab
	if response := send(t, source.handler, http.MethodDelete, "/api/servers/"+serverUUID, ""); response.Code != http.StatusNoContent {
		t.Fatalf("Löschen der Quelle: %d %s", response.Code, response.Body)
	}
	if _, err := os.Stat(filepath.Join(sourceBackups, transferBackupUUID+".tar.gz")); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("Backup auf der Quelle: %v", err)
	}
	if _, err := os.Stat(source.volume); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("Volume auf der Quelle: %v", err)
	}
	if _, err := os.Stat(filepath.Join(sourceState, serverUUID+".json")); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("Zustand der Quelle: %v", err)
	}
}

func TestTransferReceiveFailureAndCleanup(t *testing.T) {
	source := newFileFixture(t)
	target := newTargetNode(t, source.key)
	source.write(t, "server.cfg", "inhalt")
	if response := send(t, target.handler, http.MethodPost, "/api/transfers", serverConfig(t)); response.Code != http.StatusCreated {
		t.Fatalf("Vorbereiten: %d %s", response.Code, response.Body)
	}
	archive := "/api/transfers/" + serverUUID + "/archive"
	post := func(tokenID, body, contentType string) *httptest.ResponseRecorder {
		request := httptest.NewRequest(http.MethodPost, archive, strings.NewReader(body))
		request.Header.Set("Authorization", "Bearer "+transferToken(t, source.key, tokenID))
		request.Header.Set("Content-Type", contentType)
		recorder := httptest.NewRecorder()
		target.handler.ServeHTTP(recorder, request)
		return recorder
	}
	expectError(t, post("a1", "kein multipart", "text/plain"), http.StatusBadRequest, "invalid_body")
	// Dasselbe Token nur einmal
	expectError(t, post("a1", "", "text/plain"), http.StatusUnauthorized, "token_invalid")

	// Archiv mit falscher Prüfsumme: Ziel meldet den Fehler und bleibt gesperrt
	var body strings.Builder
	writer := multipart.NewWriter(&body)
	part, _ := writer.CreateFormFile("archive", "archive.tar.gz")
	instance, _ := source.manager.Get(serverUUID)
	if _, err := instance.Files().WriteBackup(context.Background(), part, nil, nil); err != nil {
		t.Fatal(err)
	}
	_ = writer.WriteField("archive-checksum", "sha256:falsch")
	_ = writer.Close()
	response := post("a2", body.String(), writer.FormDataContentType())
	expectError(t, response, http.StatusUnprocessableEntity, "transfer_failed")
	if result := waitFor(t, target.panel.results); result.Successful || !strings.Contains(result.Error, "Prüfsumme") {
		t.Fatalf("Meldung: %+v", result)
	}
	status := transferStatus(t, target.handler)
	if status.State != transfer.StateFailed || status.Error == "" {
		t.Fatalf("Ziel nach Fehler: %+v", status)
	}
	expectError(t, post("a3", body.String(), writer.FormDataContentType()), http.StatusConflict, "transfer_invalid_state")

	// Das Panel löscht den Server auf dem Ziel
	if response := send(t, target.handler, http.MethodDelete, "/api/servers/"+serverUUID, ""); response.Code != http.StatusNoContent {
		t.Fatalf("Löschen: %d %s", response.Code, response.Body)
	}
	if status := transferStatus(t, target.handler); status.State != transfer.StateNone {
		t.Fatalf("nach dem Löschen: %+v", status)
	}
	if entries, _ := os.ReadDir(target.state); len(entries) != 0 {
		t.Fatalf("Zustand nicht aufgeräumt: %v", entries)
	}

	// Vorbereiten nur für leere Ziele
	targetInstanceDir := filepath.Join(filepath.Dir(target.state), "volumes", serverUUID)
	if err := os.MkdirAll(targetInstanceDir, 0o750); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(targetInstanceDir, "alt.txt"), []byte("x"), 0o600); err != nil {
		t.Fatal(err)
	}
	expectError(t, send(t, target.handler, http.MethodPost, "/api/transfers", serverConfig(t)), http.StatusConflict, "transfer_target_not_empty")
	// Ohne Transfer-Dienst lehnt die Node ab; einen Server, den es schon gibt, überschreibt sie nicht
	expectError(t, send(t, source.handler, http.MethodPost, "/api/transfers", serverConfig(t)), http.StatusServiceUnavailable, "transfers_disabled")
	newTransferManager(t, "source", source.server, source.manager, filepath.Dir(filepath.Dir(source.volume)))
	source.handler = source.server.Handler()
	expectError(t, send(t, source.handler, http.MethodPost, "/api/transfers", serverConfig(t)), http.StatusConflict, "transfer_server_exists")
}

func TestTransferRecoverIncoming(t *testing.T) {
	s, manager, dir := serversSetup(t)
	transfers, fake, _, state := newTransferManager(t, "target", s, manager, dir)
	if err := transfers.Prepare(mustConfig(t)); err != nil {
		t.Fatal(err)
	}
	transfers.Shutdown()

	// Neustart: Der Empfang kann nicht weiterlaufen und gilt als gescheitert
	fake2 := &fakeTransferPanel{results: make(chan transfer.Result, 2)}
	restarted, err := transfer.New(transfer.Options{
		Panel: fake2, Servers: manager, StateDir: state, BackupsDir: filepath.Join(dir, "backups"),
		VolumesDir: filepath.Join(dir, "volumes"), RetryDelay: time.Millisecond,
		Logger: slog.New(slog.NewTextHandler(io.Discard, nil)),
	})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(restarted.Shutdown)
	restarted.Recover()
	if result := waitFor(t, fake2.results); result.Successful || !strings.Contains(result.Error, "neu gestartet") {
		t.Fatalf("Meldung: %+v", result)
	}
	if status := restarted.Status(serverUUID); status.State != transfer.StateFailed {
		t.Fatalf("Zustand: %+v", status)
	}
	instance, _ := manager.Get(serverUUID)
	if !instance.Transferring() {
		t.Fatal("Server nach Neustart nicht gesperrt")
	}
	select {
	case result := <-fake.results:
		t.Fatalf("alter Manager meldet: %+v", result)
	default:
	}
	if err := restarted.Release(context.Background(), serverUUID); err != nil {
		t.Fatal(err)
	}
	if instance.Transferring() {
		t.Fatal("Server nach Release noch gesperrt")
	}
	if err := manager.Delete(context.Background(), serverUUID); err != nil {
		t.Fatal(err)
	}
}

func mustConfig(t *testing.T) server.Config {
	t.Helper()
	cfg, err := server.ParseConfig([]byte(serverConfig(t)))
	if err != nil {
		t.Fatal(err)
	}
	return cfg
}

// TestTransferContract schreibt Zustand, Auftrag und Meldung so, wie Panel und Daemon sie austauschen;
// contract.test.ts prüft dieselben Dateien gegen die Zod-Schemas.
func TestTransferContract(t *testing.T) {
	started := time.Date(2026, 12, 8, 12, 0, 0, 0, time.UTC)
	status, _ := json.Marshal(transfer.Status{
		Direction: transfer.DirectionOutgoing, State: transfer.StateSending, Done: 1024, Total: 4096, StartedAt: &started,
	})
	compareContract(t, "transfer-status", status)
	none, _ := json.Marshal(transfer.Status{State: transfer.StateNone})
	compareContract(t, "transfer-status-none", none)
	request, _ := json.Marshal(transfer.SendRequest{
		URL: "https://node2.lostevo.de:8443/api/transfers/" + serverUUID + "/archive", Token: "a.b.c",
		Backups: []string{transferBackupUUID},
	})
	compareContract(t, "transfer-send", request)
	result, _ := json.Marshal(transfer.Result{Successful: false, Error: "Die Prüfsumme der Server-Dateien stimmt nicht."})
	compareContract(t, "transfer-result", result)
}

func TestCrashContract(t *testing.T) {
	crash, _ := json.Marshal(server.Crash{
		ExitCode: 137, OOMKilled: true, Crashes: 2, RestartIn: 30, At: time.Date(2026, 12, 8, 12, 0, 0, 0, time.UTC),
	})
	compareContract(t, "server-crash", crash)
}

func TestGitContract(t *testing.T) {
	body, _ := json.Marshal(struct {
		Results []server.GitResult `json:"results"`
	}{[]server.GitResult{
		{ID: "cmgit0000000000000000001", Commit: "0123456789abcdef0123456789abcdef01234567", Changed: true, At: time.Date(2026, 12, 8, 12, 0, 0, 0, time.UTC)},
		{ID: "cmgit0000000000000000002", Error: "Repository nicht gefunden oder kein Zugriff (Token prüfen)", At: time.Date(2026, 12, 8, 12, 0, 0, 0, time.UTC)},
	}})
	compareContract(t, "server-git", body)
}
