//go:build integration

// Integrationstest mit echtem Docker: make integration (als root, Docker muss laufen).
// Das Test-Image wird lokal aus internal/docker/testimage gebaut, es ist kein Registry-Zugriff nötig.

package docker

import (
	"archive/tar"
	"bytes"
	"context"
	"io"
	"log/slog"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"

	"github.com/moby/moby/client"

	"github.com/lostevo/gameserverpanel/daemon/internal/configfiles"
	"github.com/lostevo/gameserverpanel/daemon/internal/server"
	"github.com/lostevo/gameserverpanel/daemon/internal/server/servertest"
)

const (
	testImage   = "gsp-test/game:latest"
	testNetwork = "gsp-it0"
	testUUID    = "5d7e2f10-8c3b-4a6e-9f21-0b4c6d8e1a37"
)

// buildTestImage baut das Testprogramm statisch und importiert es als Image mit leerem Dateisystem.
func buildTestImage(t *testing.T, api *client.Client) {
	t.Helper()
	binary := filepath.Join(t.TempDir(), "gsptest")
	build := exec.Command("go", "build", "-o", binary, "./testimage")
	build.Env = append(os.Environ(), "CGO_ENABLED=0")
	if output, err := build.CombinedOutput(); err != nil {
		t.Fatalf("Testprogramm nicht gebaut: %v\n%s", err, output)
	}
	program, err := os.ReadFile(binary)
	if err != nil {
		t.Fatal(err)
	}
	var archive bytes.Buffer
	writer := tar.NewWriter(&archive)
	for _, dir := range []string{"tmp/", "home/", "home/container/", "mnt/", "mnt/server/", "mnt/install/"} {
		if err := writer.WriteHeader(&tar.Header{Name: dir, Typeflag: tar.TypeDir, Mode: 0o755}); err != nil {
			t.Fatal(err)
		}
	}
	if err := writer.WriteHeader(&tar.Header{Name: "gsptest", Mode: 0o755, Size: int64(len(program))}); err != nil {
		t.Fatal(err)
	}
	if _, err := writer.Write(program); err != nil {
		t.Fatal(err)
	}
	if err := writer.Close(); err != nil {
		t.Fatal(err)
	}
	result, err := api.ImageImport(context.Background(), client.ImageImportSource{Source: &archive, SourceName: "-"},
		testImage, client.ImageImportOptions{Changes: []string{`ENTRYPOINT ["/gsptest"]`}})
	if err != nil {
		t.Fatalf("Image-Import: %v", err)
	}
	_, _ = io.Copy(io.Discard, result)
	result.Close()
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

func waitFor(t *testing.T, what string, timeout time.Duration, cond func() bool) {
	t.Helper()
	deadline := time.Now().Add(timeout)
	for time.Now().Before(deadline) {
		if cond() {
			return
		}
		time.Sleep(50 * time.Millisecond)
	}
	t.Fatalf("Zeitüberschreitung: %s", what)
}

func TestServerLifecycleWithDocker(t *testing.T) {
	if os.Geteuid() != 0 {
		t.Skip("braucht root (Dateirechte für den Container-Nutzer)")
	}
	dockerClient, err := New("/var/run/docker.sock")
	if err != nil {
		t.Fatal(err)
	}
	defer dockerClient.Close()
	if _, err := dockerClient.Status(context.Background()); err != nil {
		t.Skipf("Docker nicht erreichbar: %v", err)
	}
	buildTestImage(t, dockerClient.api)
	runtime := dockerClient.Runtime()
	defer func() {
		_, _ = dockerClient.api.NetworkRemove(context.Background(), testNetwork, client.NetworkRemoveOptions{})
	}()

	dir := t.TempDir()
	for _, sub := range []string{"servers", "volumes", "logs", "install"} {
		if err := os.MkdirAll(filepath.Join(dir, sub), 0o711); err != nil {
			t.Fatal(err)
		}
	}
	reporter := servertest.NewReporter()
	manager := server.NewManager(&server.Env{
		Runtime:         runtime,
		Reporter:        reporter,
		Logger:          slog.New(slog.NewTextHandler(os.Stderr, &slog.HandlerOptions{Level: slog.LevelWarn})),
		VolumesDir:      filepath.Join(dir, "volumes"),
		LogsDir:         filepath.Join(dir, "logs"),
		InstallDir:      filepath.Join(dir, "install"),
		Network:         testNetwork,
		ContainerUID:    988,
		ContainerGID:    988,
		Timezone:        "Europe/Berlin",
		PidsLimit:       64,
		TmpfsSizeMB:     16,
		InstallerMemory: 256 * 1024 * 1024,
		StopTimeout:     3 * time.Second,
		TermTimeout:     3 * time.Second,
		CrashBackoff:    []time.Duration{500 * time.Millisecond},
	}, filepath.Join(dir, "servers"))

	port := freePort(t)
	cfg := server.Config{
		UUID:        testUUID,
		Image:       testImage,
		Startup:     "./start --memory={{SERVER_MEMORY}} --motd={{MOTD}}",
		Environment: map[string]string{"MOTD": "Hallo $(id) `whoami`"},
		Stop:        server.Stop{Type: "command", Value: "stop"},
		StartupDone: []string{")! For help, type "},
		ConfigFiles: []configfiles.File{{
			Path:    "server.properties",
			Parser:  "properties",
			Replace: []configfiles.Replacement{{Match: "server-port", Value: "{{server.build.default.port}}"}},
		}},
		Limits:       server.Limits{Memory: 128, Disk: 100, IO: 500, CPU: 50, OOMKiller: true},
		Allocations:  server.Allocations{Default: server.Allocation{IP: "127.0.0.1", Port: port}, Mappings: []server.Allocation{{IP: "127.0.0.1", Port: port}}},
		Install:      server.Install{Image: testImage, Entrypoint: "/gsptest", Script: "echo Installiere\nwrite server.properties server-port=1\nwrite eula.txt eula=true\n"},
		CrashRestart: server.CrashRestart{Enabled: true, Max: 1},
	}
	if _, err := manager.Put(cfg); err != nil {
		t.Fatal(err)
	}
	instance, err := manager.Get(testUUID)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = manager.Delete(context.Background(), testUUID) }()

	// Installation
	if err := instance.Install(false); err != nil {
		t.Fatal(err)
	}
	select {
	case report := <-reporter.Done:
		if !strings.Contains(report, "successful=true") {
			t.Fatalf("Installation: %s\n%s", report, strings.Join(instance.InstallLog(100), "\n"))
		}
	case <-time.After(2 * time.Minute):
		t.Fatal("Installation meldet kein Ergebnis")
	}
	info, err := os.Stat(filepath.Join(instance.VolumePath(), "eula.txt"))
	if err != nil {
		t.Fatal(err)
	}
	if stat, ok := info.Sys().(*syscall.Stat_t); !ok || stat.Uid != 988 {
		t.Errorf("Installierte Dateien gehören nicht dem Container-Nutzer: %+v", info.Sys())
	}
	if !slices.ContainsFunc(instance.InstallLog(100), func(line string) bool { return line == "Installiere" }) {
		t.Errorf("Install-Log: %v", instance.InstallLog(100))
	}

	// Start, Konfigurationsdatei, Befehl, Stopp
	if err := instance.Start(); err != nil {
		t.Fatal(err)
	}
	waitFor(t, "running", time.Minute, func() bool { return instance.Snapshot().State == server.StateRunning })
	console := strings.Join(instance.Console(100), "\n")
	for _, want := range []string{
		"./start --memory=128 --motd=Hallo $(id) `whoami`",
		"server-port=" + strconv.Itoa(port),
		"as uid 988",
	} {
		if !strings.Contains(console, want) {
			t.Errorf("Konsole ohne %q:\n%s", want, console)
		}
	}
	inspect, err := dockerClient.api.ContainerInspect(context.Background(), "gsp-"+testUUID, client.ContainerInspectOptions{})
	if err != nil {
		t.Fatal(err)
	}
	host := inspect.Container.HostConfig
	if inspect.Container.Config.User != "988:988" || !host.ReadonlyRootfs || host.Memory != 147*1024*1024 ||
		!slices.Contains(host.SecurityOpt, "no-new-privileges") || host.PidsLimit == nil || *host.PidsLimit != 64 {
		t.Errorf("Container-Einstellungen: user=%s ro=%v mem=%d sec=%v", inspect.Container.Config.User, host.ReadonlyRootfs, host.Memory, host.SecurityOpt)
	}
	// Live-Werte aus dem Stats-Stream von Docker
	waitFor(t, "Stats", 30*time.Second, func() bool {
		_, ok := instance.LastStats()
		return ok
	})
	stats, _ := instance.LastStats()
	if stats.MemoryBytes <= 0 || stats.MemoryLimitBytes != 147*1024*1024 || stats.CPU < 0 || stats.UptimeSeconds < 0 {
		t.Errorf("Stats: %+v", stats)
	}
	logFiles, err := instance.ListLogs()
	if err != nil || len(logFiles) != 1 {
		t.Errorf("Konsolen-Log: %v %v", logFiles, err)
	}
	if err := instance.SendCommand("hallo welt"); err != nil {
		t.Fatal(err)
	}
	waitFor(t, "Echo", 10*time.Second, func() bool {
		return slices.Contains(instance.Console(20), "> hallo welt")
	})
	if err := instance.Stop(); err != nil {
		t.Fatal(err)
	}
	waitFor(t, "offline", 30*time.Second, func() bool { return instance.Snapshot().State == server.StateOffline })
	if code := instance.Snapshot().ExitCode; code == nil || *code != 0 {
		t.Errorf("Exit-Code nach Stopp: %v", code)
	}

	// Absturz mit automatischem Neustart
	if err := instance.Start(); err != nil {
		t.Fatal(err)
	}
	waitFor(t, "running", time.Minute, func() bool { return instance.Snapshot().State == server.StateRunning })
	if err := instance.SendCommand("crash"); err != nil {
		t.Fatal(err)
	}
	waitFor(t, "Neustart nach Absturz", time.Minute, func() bool {
		snapshot := instance.Snapshot()
		return snapshot.Crashes == 1 && snapshot.State == server.StateRunning
	})

	// Stopp mit Eskalation: der Server ignoriert Befehl und SIGTERM
	if err := instance.SendCommand("ignore-stop"); err != nil {
		t.Fatal(err)
	}
	waitFor(t, "ignore", 10*time.Second, func() bool { return slices.Contains(instance.Console(20), "Ignoriere Signale") })
	if err := instance.Kill(); err != nil {
		t.Fatal(err)
	}
	waitFor(t, "offline nach Kill", 30*time.Second, func() bool { return instance.Snapshot().State == server.StateOffline })
	if code := instance.Snapshot().ExitCode; code == nil || *code != 137 {
		t.Errorf("Exit-Code nach Kill: %v", code)
	}

	// Löschen
	volume := instance.VolumePath()
	if err := manager.Delete(context.Background(), testUUID); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(volume); !os.IsNotExist(err) {
		t.Error("Server-Verzeichnis sollte gelöscht sein")
	}
	state, err := runtime.InspectContainer(context.Background(), "gsp-"+testUUID)
	if err != nil || state.Exists {
		t.Errorf("Container sollte entfernt sein: %+v %v", state, err)
	}
}
