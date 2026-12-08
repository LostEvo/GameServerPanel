package api

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"flag"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/lostevo/gameserverpanel/daemon/internal/config"
	"github.com/lostevo/gameserverpanel/daemon/internal/docker"
	"github.com/lostevo/gameserverpanel/daemon/internal/host"
	"github.com/lostevo/gameserverpanel/daemon/internal/metrics"
	"github.com/lostevo/gameserverpanel/daemon/internal/version"
)

var update = flag.Bool("update", false, "Vertragsdateien in testdata/contract neu schreiben")

const contractDir = "../../testdata/contract"

const testToken = "2emqy4qc2an8c8ua.GIe0A_L8w2jbhEXmq5xsNGtKH4H6KxjzMeqBdhbIltY"

type fakeDocker struct {
	status docker.Status
	err    error
}

func (f fakeDocker) Status(context.Context) (docker.Status, error) { return f.status, f.err }

func testConfig(t *testing.T, port int) *config.Config {
	t.Helper()
	cfg, err := config.Parse([]byte(`uuid: "760d1212-33de-4874-a780-0842a062804b"
token_id: "2emqy4qc2an8c8ua"
token: "GIe0A_L8w2jbhEXmq5xsNGtKH4H6KxjzMeqBdhbIltY"
panel_url: "https://gsp.lostevo.de"
api:
  host: "127.0.0.1"
  port: ` + strconv.Itoa(port) + `
  tls:
    mode: "off"
sftp:
  port: 2022
system:
  data_directory: "/var/lib/gsp"
`))
	if err != nil {
		t.Fatal(err)
	}
	return cfg
}

func testServer(t *testing.T, dockerSource DockerStatus) *Server {
	t.Helper()
	buffer := metrics.NewBuffer()
	start := time.Date(2026, 12, 6, 12, 0, 0, 0, time.UTC)
	for i := range 3 {
		buffer.Add(metrics.Sample{
			TS:        start.Add(time.Duration(i) * time.Minute),
			CPU:       12.5 + float64(i),
			MemUsed:   18 * 1024 * 1024 * 1024,
			MemTotal:  64 * 1024 * 1024 * 1024,
			DiskUsed:  180 * 1024 * 1024 * 1024,
			DiskTotal: 931 * 1024 * 1024 * 1024,
			NetRx:     150 * 1024 * 1024,
			NetTx:     48 * 1024 * 1024,
		})
	}
	return New(Options{
		Config: testConfig(t, 8080),
		Host: &host.Host{
			ProcDir:       "../host/testdata/proc",
			OSReleasePath: "../host/testdata/etc/os-release",
			Statfs:        func(string) (uint64, uint64, error) { return 931 * 1024 * 1024 * 1024, 180 * 1024 * 1024 * 1024, nil },
			Kernel:        func() (string, error) { return "6.8.0-49-generic", nil },
			Threads:       func() int { return 8 },
			Architecture:  "amd64",
		},
		Metrics: buffer,
		Docker:  dockerSource,
		Logger:  slog.New(slog.NewTextHandler(io.Discard, nil)),
		Version: "0.1.0-test",
	})
}

func do(t *testing.T, handler http.Handler, method, target, token string) *httptest.ResponseRecorder {
	t.Helper()
	request := httptest.NewRequest(method, target, nil)
	if token != "" {
		request.Header.Set("Authorization", "Bearer "+token)
	}
	recorder := httptest.NewRecorder()
	handler.ServeHTTP(recorder, request)
	return recorder
}

// compareContract vergleicht die Antwort mit testdata/contract/<name>.json. Dieselben Dateien prüft
// packages/shared/src/daemon/contract.test.ts gegen die Zod-Schemas des Panels.
func compareContract(t *testing.T, name string, body []byte) {
	t.Helper()
	var pretty bytes.Buffer
	if err := json.Indent(&pretty, body, "", "  "); err != nil {
		t.Fatalf("kein JSON: %v", err)
	}
	path := filepath.Join(contractDir, name+".json")
	if *update {
		if err := os.WriteFile(path, pretty.Bytes(), 0o644); err != nil {
			t.Fatal(err)
		}
		return
	}
	want, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("%v (mit -update erzeugen)", err)
	}
	if !bytes.Equal(pretty.Bytes(), want) {
		t.Errorf("%s weicht vom Vertrag ab (mit -update neu schreiben, wenn gewollt):\n%s", path, pretty.String())
	}
}

func TestHealthNeedsNoToken(t *testing.T) {
	response := do(t, testServer(t, fakeDocker{}).Handler(), http.MethodGet, "/api/health", "")
	if response.Code != http.StatusOK || response.Header().Get("Cache-Control") != "no-store" {
		t.Errorf("Health: %d %v", response.Code, response.Header())
	}
}

// Der Health-Endpunkt verrät dem Browser, ob die Konsole von seinem Origin aus verbinden darf.
func TestHealthReportsOrigin(t *testing.T) {
	server := testServer(t, fakeDocker{})
	allowed := server.panelOrigin()
	for origin, want := range map[string]string{
		"":                     `{"status":"ok","apiVersion":` + strconv.Itoa(version.APIVersion) + `}`,
		allowed:                `"originAllowed":true`,
		"https://evil.example": `"originAllowed":false`,
	} {
		request := httptest.NewRequest(http.MethodGet, "/api/health", nil)
		if origin != "" {
			request.Header.Set("Origin", origin)
		}
		response := httptest.NewRecorder()
		server.Handler().ServeHTTP(response, request)
		body := strings.TrimSpace(response.Body.String())
		if !strings.Contains(body, want) {
			t.Errorf("Origin %q: %s, erwartet %s", origin, body, want)
		}
		if cors := response.Header().Get("Access-Control-Allow-Origin"); (origin != "") != (cors == "*") {
			t.Errorf("Origin %q: CORS %q", origin, cors)
		}
	}
}

// Jede Antwort trägt die API-Version, auch Fehler und unbekannte Endpunkte: Daran erkennt das Panel einen
// veralteten Daemon.
func TestAPIVersionHeader(t *testing.T) {
	handler := testServer(t, fakeDocker{}).Handler()
	want := strconv.Itoa(version.APIVersion)
	for _, path := range []string{"/api/health", "/api/system", "/api/gibt-es-nicht"} {
		response := do(t, handler, http.MethodGet, path, "")
		if got := response.Header().Get(version.APIVersionHeader); got != want {
			t.Errorf("%s: %s = %q, erwartet %q", path, version.APIVersionHeader, got, want)
		}
	}
}

func TestTokenIsRequired(t *testing.T) {
	handler := testServer(t, fakeDocker{}).Handler()
	for _, token := range []string{"", "2emqy4qc2an8c8ua.falsch", "falsch", testToken + "x"} {
		for _, path := range []string{"/api/system", "/api/metrics"} {
			response := do(t, handler, http.MethodGet, path, token)
			if response.Code != http.StatusUnauthorized || response.Header().Get("WWW-Authenticate") == "" {
				t.Errorf("%s mit %q: %d", path, token, response.Code)
			}
		}
	}
}

func TestSystemContract(t *testing.T) {
	status := docker.Status{Version: "27.3.1", Running: true, ContainersRunning: 4, ContainersTotal: 5}
	response := do(t, testServer(t, fakeDocker{status: status}).Handler(), http.MethodGet, "/api/system", testToken)
	if response.Code != http.StatusOK {
		t.Fatalf("Status %d: %s", response.Code, response.Body)
	}
	compareContract(t, "system", response.Body.Bytes())
}

func TestSystemWithoutDocker(t *testing.T) {
	response := do(t, testServer(t, fakeDocker{err: errors.New("weg")}).Handler(), http.MethodGet, "/api/system", testToken)
	var info SystemInfo
	if err := json.Unmarshal(response.Body.Bytes(), &info); err != nil {
		t.Fatal(err)
	}
	if response.Code != http.StatusOK || info.Docker.Running || info.Docker.Version != "" {
		t.Errorf("Docker = %+v", info.Docker)
	}
}

func TestMetricsContract(t *testing.T) {
	handler := testServer(t, fakeDocker{}).Handler()
	response := do(t, handler, http.MethodGet, "/api/metrics", testToken)
	if response.Code != http.StatusOK {
		t.Fatalf("Status %d", response.Code)
	}
	compareContract(t, "metrics", response.Body.Bytes())

	response = do(t, handler, http.MethodGet, "/api/metrics?since=2026-12-06T12:01:00.000Z", testToken)
	var body MetricsResponse
	if err := json.Unmarshal(response.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	if len(body.Samples) != 1 || body.Samples[0].TS.Minute() != 2 {
		t.Errorf("since-Filter: %+v", body.Samples)
	}
	response = do(t, handler, http.MethodGet, "/api/metrics?since=2030-01-01T00:00:00Z", testToken)
	if !bytes.Contains(response.Body.Bytes(), []byte(`"samples":[]`)) {
		t.Errorf("leere Liste statt null erwartet: %s", response.Body)
	}
	response = do(t, handler, http.MethodGet, "/api/metrics?since=gestern", testToken)
	if response.Code != http.StatusBadRequest {
		t.Errorf("ungültiges since: %d", response.Code)
	}
}

func TestUnknownRoutes(t *testing.T) {
	handler := testServer(t, fakeDocker{}).Handler()
	if code := do(t, handler, http.MethodGet, "/gibt/es/nicht", "").Code; code != http.StatusNotFound {
		t.Errorf("404 erwartet, bekam %d", code)
	}
	if code := do(t, handler, http.MethodPost, "/api/system", testToken).Code; code != http.StatusMethodNotAllowed {
		t.Errorf("405 erwartet, bekam %d", code)
	}
}

func TestRecoverPanics(t *testing.T) {
	s := testServer(t, fakeDocker{})
	handler := s.recoverPanics(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { panic("kaputt") }))
	response := do(t, handler, http.MethodGet, "/", "")
	if response.Code != http.StatusInternalServerError {
		t.Errorf("500 erwartet, bekam %d", response.Code)
	}
}

func TestClientAddress(t *testing.T) {
	request := httptest.NewRequest(http.MethodGet, "/", nil)
	request.RemoteAddr = "127.0.0.1:5000"
	request.Header.Set("X-Forwarded-For", "203.0.113.7, 10.0.0.1")
	if got := clientAddress(request); got != "203.0.113.7" {
		t.Errorf("hinter Proxy: %s", got)
	}
	request.RemoteAddr = "198.51.100.2:5000"
	if got := clientAddress(request); got != "198.51.100.2" {
		t.Errorf("direkt (X-Forwarded-For wird ignoriert): %s", got)
	}
}

func freePort(t *testing.T) int {
	t.Helper()
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer listener.Close()
	return listener.Addr().(*net.TCPAddr).Port
}

func TestRunServesAndShutsDown(t *testing.T) {
	s := testServer(t, fakeDocker{})
	port := freePort(t)
	s.opts.Config = testConfig(t, port)
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() { done <- s.Run(ctx) }()

	url := "http://127.0.0.1:" + strconv.Itoa(port) + "/api/health"
	var response *http.Response
	var err error
	for range 50 {
		if response, err = http.Get(url); err == nil {
			break
		}
		time.Sleep(20 * time.Millisecond)
	}
	if err != nil {
		t.Fatalf("Server nicht erreichbar: %v", err)
	}
	response.Body.Close()
	if response.StatusCode != http.StatusOK {
		t.Errorf("Health: %d", response.StatusCode)
	}

	// Ein zweiter Server auf demselben Port muss sofort mit einem Fehler zurückkehren.
	if err := New(s.opts).Run(context.Background()); err == nil {
		t.Error("Fehler bei belegtem Port erwartet")
	}

	cancel()
	select {
	case err := <-done:
		if err != nil {
			t.Errorf("Run: %v", err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("Server fährt nicht herunter")
	}
}
