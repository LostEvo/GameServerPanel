package api

import (
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/coder/websocket"

	"github.com/lostevo/gameserverpanel/daemon/internal/panel"
	"github.com/lostevo/gameserverpanel/daemon/internal/server"
	"github.com/lostevo/gameserverpanel/daemon/internal/token"
)

const (
	testNodeUUID = "760d1212-33de-4874-a780-0842a062804b"
	panelOrigin  = "https://gsp.lostevo.de"
)

type activityRecorder struct {
	mu      sync.Mutex
	entries []panel.Activity
}

func (a *activityRecorder) Add(entry panel.Activity) {
	a.mu.Lock()
	defer a.mu.Unlock()
	a.entries = append(a.entries, entry)
}

func (a *activityRecorder) all() []panel.Activity {
	a.mu.Lock()
	defer a.mu.Unlock()
	return append([]panel.Activity(nil), a.entries...)
}

type wsFixture struct {
	server   *Server
	http     *httptest.Server
	manager  *server.Manager
	key      ed25519.PrivateKey
	activity *activityRecorder
	logsDir  string
}

func newWSFixture(t *testing.T) *wsFixture {
	t.Helper()
	_, manager := serversHandler(t)
	public, private, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	s := testServer(t, fakeDocker{})
	s.opts.Servers = manager
	s.opts.Tokens = token.NewVerifier(testNodeUUID, func(context.Context) (map[string]ed25519.PublicKey, error) {
		return map[string]ed25519.PublicKey{"k1": public}, nil
	}, time.Now)
	recorder := &activityRecorder{}
	s.opts.Activity = recorder
	httpServer := httptest.NewServer(s.Handler())
	t.Cleanup(func() {
		s.CloseConnections()
		httpServer.Close()
	})
	if response := send(t, s.Handler(), http.MethodPut, "/api/servers/"+serverUUID, serverConfig(t)); response.Code != http.StatusCreated {
		t.Fatalf("PUT: %d %s", response.Code, response.Body)
	}
	instance, _ := manager.Get(serverUUID)
	return &wsFixture{
		server: s, http: httpServer, manager: manager, key: private, activity: recorder,
		logsDir: filepath.Dir(filepath.Dir(filepath.Join(instance.VolumePath(), "x"))),
	}
}

func (f *wsFixture) token(t *testing.T, user string, permissions []string, issued time.Time, lifetime time.Duration) string {
	t.Helper()
	head, _ := json.Marshal(map[string]string{"alg": "EdDSA", "typ": "JWT", "kid": "k1"})
	claims, _ := json.Marshal(token.Claims{
		Issuer: panelOrigin, Subject: user, Audience: testNodeUUID, ServerUUID: serverUUID,
		Permissions: permissions, ID: user + "-" + issued.String(),
		IssuedAt: issued.Unix(), ExpiresAt: issued.Add(lifetime).Unix(), Purpose: token.PurposeConsole,
	})
	input := base64.RawURLEncoding.EncodeToString(head) + "." + base64.RawURLEncoding.EncodeToString(claims)
	return input + "." + base64.RawURLEncoding.EncodeToString(ed25519.Sign(f.key, []byte(input)))
}

func (f *wsFixture) dial(t *testing.T) *websocket.Conn {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	url := "ws" + strings.TrimPrefix(f.http.URL, "http") + "/api/servers/" + serverUUID + "/ws"
	conn, _, err := websocket.Dial(ctx, url, &websocket.DialOptions{HTTPHeader: http.Header{"Origin": {panelOrigin}}})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { conn.CloseNow() })
	return conn
}

func writeJSONMessage(t *testing.T, conn *websocket.Conn, message any) {
	t.Helper()
	data, _ := json.Marshal(message)
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if err := conn.Write(ctx, websocket.MessageText, data); err != nil {
		t.Fatal(err)
	}
}

type received struct {
	Type        string           `json:"type"`
	Permissions []string         `json:"permissions"`
	Status      *server.Snapshot `json:"status"`
	Stats       *server.Stats    `json:"stats"`
	Console     []string         `json:"console"`
	Install     []string         `json:"install"`
	Lines       []string         `json:"lines"`
	Code        string           `json:"code"`
}

// next liest Nachrichten, bis match zutrifft.
func next(t *testing.T, conn *websocket.Conn, what string, match func(received) bool) received {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	for {
		_, data, err := conn.Read(ctx)
		if err != nil {
			t.Fatalf("%s: %v", what, err)
		}
		var message received
		if err := json.Unmarshal(data, &message); err != nil {
			t.Fatal(err)
		}
		if match(message) {
			return message
		}
	}
}

// closeCode wartet auf das Ende der Verbindung und liefert den Close-Code.
func closeCode(t *testing.T, conn *websocket.Conn) websocket.StatusCode {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	for {
		if _, _, err := conn.Read(ctx); err != nil {
			return websocket.CloseStatus(err)
		}
	}
}

func authenticate(t *testing.T, f *wsFixture, permissions []string) (*websocket.Conn, received) {
	t.Helper()
	conn := f.dial(t)
	writeJSONMessage(t, conn, map[string]string{"type": "auth", "token": f.token(t, "user1", permissions, time.Now(), 10*time.Minute)})
	ready := next(t, conn, "ready", func(m received) bool { return true })
	if ready.Type != "ready" {
		t.Fatalf("erste Nachricht: %+v", ready)
	}
	return conn, ready
}

func TestWebsocketChecksOriginAndServer(t *testing.T) {
	f := newWSFixture(t)
	handler := f.server.Handler()
	for origin, status := range map[string]int{"": http.StatusForbidden, "https://evil.example": http.StatusForbidden} {
		request := httptest.NewRequest(http.MethodGet, "/api/servers/"+serverUUID+"/ws", nil)
		if origin != "" {
			request.Header.Set("Origin", origin)
		}
		recorder := httptest.NewRecorder()
		handler.ServeHTTP(recorder, request)
		if recorder.Code != status {
			t.Errorf("Origin %q: %d", origin, recorder.Code)
		}
	}
	request := httptest.NewRequest(http.MethodGet, "/api/servers/00000000-0000-0000-0000-000000000000/ws", nil)
	request.Header.Set("Origin", panelOrigin)
	recorder := httptest.NewRecorder()
	handler.ServeHTTP(recorder, request)
	expectError(t, recorder, http.StatusNotFound, "server_not_found")
}

func TestWebsocketRejectsBadAuthentication(t *testing.T) {
	f := newWSFixture(t)
	conn := f.dial(t)
	writeJSONMessage(t, conn, map[string]string{"type": "command", "command": "op me"})
	if code := closeCode(t, conn); code != closeAuthFailed {
		t.Errorf("ohne Anmeldung: %d", code)
	}
	conn = f.dial(t)
	writeJSONMessage(t, conn, map[string]string{"type": "auth", "token": "a.b.c"})
	if code := closeCode(t, conn); code != closeAuthFailed {
		t.Errorf("falsches Token: %d", code)
	}
	conn = f.dial(t)
	expired := f.token(t, "user1", []string{permConsoleRead}, time.Now().Add(-11*time.Minute), 10*time.Minute)
	writeJSONMessage(t, conn, map[string]string{"type": "auth", "token": expired})
	if code := closeCode(t, conn); code != closeTokenExpired {
		t.Errorf("abgelaufenes Token: %d", code)
	}
}

func TestWebsocketConsoleCommandsAndPermissions(t *testing.T) {
	f := newWSFixture(t)
	conn, ready := authenticate(t, f, []string{permConsoleRead, permConsoleWrite})
	if ready.Status == nil || ready.Status.State != server.StateOffline || ready.Console == nil || ready.Stats != nil {
		t.Fatalf("ready: %+v", ready)
	}
	instance, _ := f.manager.Get(serverUUID)
	if err := instance.Start(); err != nil {
		t.Fatal(err)
	}
	// Die Startzeile kommt vor dem Status running, denn erst sie schaltet den Server auf running.
	next(t, conn, "Konsole", func(m received) bool {
		return m.Type == "console" && strings.Contains(strings.Join(m.Lines, "\n"), "Done (")
	})
	next(t, conn, "running", func(m received) bool { return m.Type == "status" && m.Status.State == server.StateRunning })
	stats := next(t, conn, "stats", func(m received) bool { return m.Type == "stats" })
	if stats.Stats.MemoryBytes != 256<<20 {
		t.Errorf("stats: %+v", stats.Stats)
	}

	writeJSONMessage(t, conn, map[string]string{"type": "command", "command": "say hallo"})
	next(t, conn, "Echo", func(m received) bool {
		return m.Type == "console" && strings.Contains(strings.Join(m.Lines, "\n"), "> say hallo")
	})
	entries := f.activity.all()
	if len(entries) != 1 || entries[0].Event != activityCommand || entries[0].User != "user1" || entries[0].Server != serverUUID ||
		entries[0].Properties["command"] != "say hallo" || entries[0].IP != "127.0.0.1" {
		t.Errorf("Aktivität: %+v", entries)
	}
	writeJSONMessage(t, conn, map[string]string{"type": "command", "command": "zwei\nzeilen"})
	if m := next(t, conn, "Fehler", func(m received) bool { return m.Type == "error" }); m.Code != "invalid_command" {
		t.Errorf("mehrzeilig: %+v", m)
	}
	writeJSONMessage(t, conn, map[string]string{"type": "unbekannt"})
	if m := next(t, conn, "Fehler", func(m received) bool { return m.Type == "error" }); m.Code != "invalid_message" {
		t.Errorf("unbekannt: %+v", m)
	}
	// Zweite Verbindung im Betrieb: Verlauf und Stats kommen sofort mit
	second, readyRunning := authenticate(t, f, []string{permConsoleRead})
	if readyRunning.Status.State != server.StateRunning || len(readyRunning.Console) == 0 {
		t.Errorf("ready im Betrieb: %+v", readyRunning)
	}
	writeJSONMessage(t, second, map[string]string{"type": "command", "command": "op user1"})
	if m := next(t, second, "Fehler", func(m received) bool { return m.Type == "error" }); m.Code != "forbidden" {
		t.Errorf("ohne Schreibrecht: %+v", m)
	}
	// Ohne Leserecht: kein Verlauf
	_, readyBlind := authenticate(t, f, []string{"control.start"})
	if readyBlind.Console != nil || readyBlind.Install != nil {
		t.Errorf("Konsole ohne Leserecht: %+v", readyBlind)
	}
	if len(f.activity.all()) != 1 {
		t.Error("abgelehnte Befehle wurden protokolliert")
	}
}

func TestWebsocketCommandRateLimit(t *testing.T) {
	f := newWSFixture(t)
	conn, _ := authenticate(t, f, []string{permConsoleRead, permConsoleWrite})
	instance, _ := f.manager.Get(serverUUID)
	if err := instance.Start(); err != nil {
		t.Fatal(err)
	}
	next(t, conn, "running", func(m received) bool { return m.Type == "status" && m.Status.State == server.StateRunning })
	for range wsCommandBurst + 5 {
		writeJSONMessage(t, conn, map[string]string{"type": "command", "command": "spam"})
	}
	next(t, conn, "Ratenlimit", func(m received) bool { return m.Type == "error" && m.Code == "rate_limited" })
}

func TestWebsocketTokenRenewalAndExpiry(t *testing.T) {
	f := newWSFixture(t)
	conn := f.dial(t)
	writeJSONMessage(t, conn, map[string]string{"type": "auth", "token": f.token(t, "user1", []string{permConsoleRead}, time.Now(), 2*time.Second)})
	next(t, conn, "ready", func(m received) bool { return m.Type == "ready" })
	next(t, conn, "Warnung", func(m received) bool { return m.Type == "token_expiring" })
	writeJSONMessage(t, conn, map[string]string{"type": "auth", "token": f.token(t, "user1", []string{permConsoleRead, permConsoleWrite}, time.Now(), 10*time.Minute)})
	renewed := next(t, conn, "auth_ok", func(m received) bool { return m.Type == "auth_ok" })
	if len(renewed.Permissions) != 2 {
		t.Errorf("neue Rechte: %+v", renewed)
	}
	// Token eines anderen Nutzers darf die Verbindung nicht übernehmen
	writeJSONMessage(t, conn, map[string]string{"type": "auth", "token": f.token(t, "user2", []string{permConsoleRead}, time.Now(), 10*time.Minute)})
	if code := closeCode(t, conn); code != closeAuthFailed {
		t.Errorf("fremdes Token: %d", code)
	}

	short := f.dial(t)
	writeJSONMessage(t, short, map[string]string{"type": "auth", "token": f.token(t, "user1", []string{permConsoleRead}, time.Now(), 1500*time.Millisecond)})
	if code := closeCode(t, short); code != closeTokenExpired {
		t.Errorf("Ablauf: %d", code)
	}
}

func TestWebsocketRevokeSuspendAndDelete(t *testing.T) {
	f := newWSFixture(t)
	conn, _ := authenticate(t, f, []string{permConsoleRead})
	other := f.dial(t)
	writeJSONMessage(t, other, map[string]string{"type": "auth", "token": f.token(t, "user2", []string{permConsoleRead}, time.Now(), 10*time.Minute)})
	next(t, other, "ready", func(m received) bool { return m.Type == "ready" })

	if response := send(t, f.server.Handler(), http.MethodPost, "/api/servers/"+serverUUID+"/ws/revoke", `{"users":["user1"]}`); response.Code != http.StatusNoContent {
		t.Fatalf("revoke: %d %s", response.Code, response.Body)
	}
	if code := closeCode(t, conn); code != closeTokenRevoked {
		t.Errorf("gesperrter Nutzer: %d", code)
	}
	// Ein vor der Sperre ausgestelltes Token gilt nicht mehr, ein danach ausgestelltes schon
	stale := f.dial(t)
	writeJSONMessage(t, stale, map[string]string{"type": "auth", "token": f.token(t, "user1", []string{permConsoleRead}, time.Now().Add(-2*time.Second), 10*time.Minute)})
	if code := closeCode(t, stale); code != closeTokenRevoked {
		t.Errorf("altes Token: %d", code)
	}
	fresh := f.dial(t)
	writeJSONMessage(t, fresh, map[string]string{"type": "auth", "token": f.token(t, "user1", []string{permConsoleRead}, time.Now().Add(2*time.Second), 10*time.Minute)})
	next(t, fresh, "ready", func(m received) bool { return m.Type == "ready" })

	// Sperre des Servers trennt alle
	var cfg map[string]any
	_ = json.Unmarshal([]byte(serverConfig(t)), &cfg)
	cfg["suspended"] = true
	suspended, _ := json.Marshal(cfg)
	if response := send(t, f.server.Handler(), http.MethodPut, "/api/servers/"+serverUUID, string(suspended)); response.Code != http.StatusOK {
		t.Fatalf("PUT: %d", response.Code)
	}
	for _, c := range []*websocket.Conn{other, fresh} {
		if code := closeCode(t, c); code != closeSuspended {
			t.Errorf("gesperrter Server: %d", code)
		}
	}
	blocked := f.dial(t)
	writeJSONMessage(t, blocked, map[string]string{"type": "auth", "token": f.token(t, "user1", []string{permConsoleRead}, time.Now().Add(2*time.Second), 10*time.Minute)})
	if code := closeCode(t, blocked); code != closeSuspended {
		t.Errorf("Anmeldung bei gesperrtem Server: %d", code)
	}

	cfg["suspended"] = false
	unsuspended, _ := json.Marshal(cfg)
	send(t, f.server.Handler(), http.MethodPut, "/api/servers/"+serverUUID, string(unsuspended))
	instance, _ := f.manager.Get(serverUUID)
	deadline := time.Now().Add(5 * time.Second)
	for instance.Snapshot().Suspended && time.Now().Before(deadline) {
		time.Sleep(5 * time.Millisecond)
	}
	last := f.dial(t)
	writeJSONMessage(t, last, map[string]string{"type": "auth", "token": f.token(t, "user1", []string{permConsoleRead}, time.Now().Add(2*time.Second), 10*time.Minute)})
	next(t, last, "ready", func(m received) bool { return m.Type == "ready" })
	if response := send(t, f.server.Handler(), http.MethodDelete, "/api/servers/"+serverUUID, ""); response.Code != http.StatusNoContent {
		t.Fatalf("DELETE: %d", response.Code)
	}
	if code := closeCode(t, last); code != closeServerDeleted {
		t.Errorf("gelöschter Server: %d", code)
	}
}

func TestWebsocketClosesOnShutdown(t *testing.T) {
	f := newWSFixture(t)
	conn, _ := authenticate(t, f, []string{permConsoleRead})
	f.server.CloseConnections()
	if code := closeCode(t, conn); code != websocket.StatusGoingAway {
		t.Errorf("Herunterfahren: %d", code)
	}
}

func TestLogEndpoints(t *testing.T) {
	f := newWSFixture(t)
	handler := f.server.Handler()
	instance, _ := f.manager.Get(serverUUID)
	logDir := filepath.Join(filepath.Dir(filepath.Dir(instance.VolumePath())), "logs", serverUUID)
	if err := os.MkdirAll(logDir, 0o750); err != nil {
		t.Fatal(err)
	}
	content := "18:45:01 [GSP] Server wird gestartet …\n18:45:03 Done (0.1s)! For help, type \"help\"\n18:52:10 [GSP] Server abgestürzt (Exit-Code 1).\n"
	if err := os.WriteFile(filepath.Join(logDir, "console-2026-12-05.log"), []byte(content), 0o640); err != nil {
		t.Fatal(err)
	}
	base := "/api/servers/" + serverUUID + "/logs"
	response := send(t, handler, http.MethodGet, base, "")
	compareContract(t, "server-logs", response.Body.Bytes())
	response = send(t, handler, http.MethodGet, base+"/2026-12-05?system=1&q=abgest%C3%BCrzt", "")
	compareContract(t, "server-log-page", response.Body.Bytes())
	expectError(t, send(t, handler, http.MethodGet, base+"/2026-12-04", ""), http.StatusNotFound, "log_not_found")
	expectError(t, send(t, handler, http.MethodGet, base+"/2026-12-05?limit=0", ""), http.StatusBadRequest, "invalid_limit")
	expectError(t, send(t, handler, http.MethodGet, base+"/2026-12-05?q="+strings.Repeat("x", 201), ""), http.StatusBadRequest, "invalid_query")

	response = send(t, handler, http.MethodGet, base+"/2026-12-05/download", "")
	if response.Code != http.StatusOK || response.Body.String() != content ||
		response.Header().Get("Content-Disposition") != `attachment; filename="console-2026-12-05.log"` {
		t.Errorf("Download: %d %v %q", response.Code, response.Header(), response.Body)
	}
	if response := do(t, handler, http.MethodGet, base, ""); response.Code != http.StatusUnauthorized {
		t.Errorf("Logs ohne Token: %d", response.Code)
	}
}

func TestServerMetricsEndpoint(t *testing.T) {
	f := newWSFixture(t)
	response := send(t, f.server.Handler(), http.MethodGet, "/api/metrics/servers?since=2026-12-06T12:00:00Z", "")
	if response.Code != http.StatusOK || strings.TrimSpace(response.Body.String()) != `{"intervalSeconds":60,"servers":{}}` {
		t.Errorf("leer: %d %s", response.Code, response.Body)
	}
	expectError(t, send(t, f.server.Handler(), http.MethodGet, "/api/metrics/servers?since=gestern", ""), http.StatusBadRequest, "invalid_since")
	// Form der Antwort mit Werten für den Vertragstest
	sample, _ := json.Marshal(ServerMetricsResponse{IntervalSeconds: 60, Servers: map[string][]server.MetricSample{
		serverUUID: {{TS: time.Date(2026, 12, 6, 12, 0, 0, 0, time.UTC), CPU: 37.5, MemUsed: 812 << 20, DiskUsed: 1536 << 20, NetRx: 524288, NetTx: 131072}},
	}})
	compareContract(t, "server-metrics", sample)
}

// TestWebsocketMessageContract schreibt jede Nachrichtenart mit festen Werten; contract.test.ts prüft sie
// gegen wsServerMessageSchema.
func TestWebsocketMessageContract(t *testing.T) {
	expires := time.Date(2026, 12, 6, 12, 10, 0, 0, time.UTC)
	status := server.Snapshot{UUID: serverUUID, State: server.StateRunning, DiskBytes: 1536 << 20}
	stats := server.Stats{CPU: 37.5, MemoryBytes: 812 << 20, MemoryLimitBytes: 2355 << 20, NetRxBytes: 1 << 20, NetTxBytes: 1 << 19, DiskBytes: 1536 << 20, UptimeSeconds: 3600}
	messages := []any{
		wsReady{Type: "ready", Permissions: []string{permConsoleRead, permConsoleWrite}, ExpiresAt: expires, Status: status, Stats: &stats,
			Console: []string{"[GSP] Server wird gestartet …", `Done (0.1s)! For help, type "help"`}, Install: []string{}},
		wsReady{Type: "ready", Permissions: []string{"control.start"}, ExpiresAt: expires, Status: server.Snapshot{UUID: serverUUID, State: server.StateOffline}},
		wsLines{Type: "console", Lines: []string{"> list", "There are 0 of a max of 20 players online"}},
		wsLines{Type: "install", Lines: []string{"[GSP] Install-Skript läuft …"}},
		wsStatus{Type: "status", Status: status},
		wsStats{Type: "stats", Stats: stats},
		wsAuthOK{Type: "auth_ok", Permissions: []string{permConsoleRead}, ExpiresAt: expires},
		wsExpiring{Type: "token_expiring", ExpiresAt: expires},
		wsError{Type: "error", Code: "rate_limited", Message: "Zu viele Befehle, bitte kurz warten."},
	}
	data, err := json.Marshal(messages)
	if err != nil {
		t.Fatal(err)
	}
	compareContract(t, "ws-messages", data)
}

func TestActivityQueueIsOptional(t *testing.T) {
	f := newWSFixture(t)
	f.server.opts.Activity = nil
	conn, _ := authenticate(t, f, []string{permConsoleRead, permConsoleWrite})
	writeJSONMessage(t, conn, map[string]string{"type": "command", "command": "list"})
	if m := next(t, conn, "Fehler", func(m received) bool { return m.Type == "error" }); m.Code != "server_not_running" {
		t.Errorf("Befehl bei gestopptem Server: %+v", m)
	}
	if errors.Is(nil, token.ErrInvalid) {
		t.Fatal("unerreichbar")
	}
}

// TestRemoteActivityContract schreibt den Rumpf, den der Daemon an POST /api/remote/activity schickt.
func TestRemoteActivityContract(t *testing.T) {
	at := time.Date(2026, 12, 6, 12, 3, 4, 123456789, time.UTC)
	user := "ck3x0d1q50000u8l2b1z9a7wq"
	entry := func(event string, properties map[string]string) panel.Activity {
		return panel.Activity{Event: event, Server: serverUUID, User: user, IP: "2001:db8::1", At: at, Properties: properties}
	}
	// Alle Ereignisse, die Daemon-Pakete melden: Konsole (api), Up- und Downloads (api), SFTP (sftpd).
	body, err := json.Marshal(map[string][]panel.Activity{"events": {
		entry(activityCommand, map[string]string{"command": "say hallo"}),
		entry("server:file.upload", map[string]string{"path": "/maps/de_dust.bsp", "size": "4096"}),
		entry("server:file.download", map[string]string{"path": "/server.properties"}),
		entry("server:sftp.write", map[string]string{"path": "/plugins/config.yml"}),
		entry("server:sftp.rename", map[string]string{"from": "/a.txt", "to": "/b.txt"}),
		entry("server:sftp.delete", map[string]string{"path": "/old.log"}),
		entry("server:sftp.create-directory", map[string]string{"path": "/plugins"}),
	}})
	if err != nil {
		t.Fatal(err)
	}
	compareContract(t, "remote-activity", body)
}
