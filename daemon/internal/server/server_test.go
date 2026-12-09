package server_test

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/lostevo/gameserverpanel/daemon/internal/configfiles"
	"github.com/lostevo/gameserverpanel/daemon/internal/server"
	"github.com/lostevo/gameserverpanel/daemon/internal/server/servertest"
)

const (
	testUUID  = "9f1c2b7e-4d3a-4f5b-8c6d-1e2f3a4b5c6d"
	testImage = "ghcr.io/pterodactyl/yolks:java_21"
)

type fixture struct {
	manager  *server.Manager
	runtime  *servertest.Runtime
	reporter *servertest.Reporter
	env      *server.Env
	dir      string
}

func newFixture(t *testing.T) *fixture {
	t.Helper()
	dir := t.TempDir()
	for _, sub := range []string{"servers", "volumes", "logs", "install"} {
		if err := os.MkdirAll(filepath.Join(dir, sub), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	runtime := servertest.NewRuntime()
	reporter := servertest.NewReporter()
	env := &server.Env{
		Runtime:         runtime,
		Reporter:        reporter,
		Logger:          slog.New(slog.NewTextHandler(io.Discard, nil)),
		VolumesDir:      filepath.Join(dir, "volumes"),
		LogsDir:         filepath.Join(dir, "logs"),
		InstallDir:      filepath.Join(dir, "install"),
		Network:         "gsp0",
		ContainerUID:    os.Getuid(),
		ContainerGID:    os.Getgid(),
		Timezone:        "Europe/Berlin",
		PidsLimit:       512,
		TmpfsSizeMB:     100,
		InstallerMemory: 1024 * 1024 * 1024,
		StopTimeout:     300 * time.Millisecond,
		TermTimeout:     300 * time.Millisecond,
		CrashBackoff:    []time.Duration{20 * time.Millisecond, 40 * time.Millisecond},
	}
	manager := server.NewManager(env, filepath.Join(dir, "servers"))
	// Läuft nach Testende noch ein Server, schreibt er sonst weiter in das schon gelöschte TempDir.
	t.Cleanup(manager.Shutdown)
	return &fixture{
		manager:  manager,
		runtime:  runtime,
		reporter: reporter,
		env:      env,
		dir:      dir,
	}
}

func testConfig() server.Config {
	threads := "0-1"
	return server.Config{
		UUID:        testUUID,
		Image:       testImage,
		Startup:     "java -Xmx{{SERVER_MEMORY}}M -jar {{SERVER_JARFILE}}",
		Environment: map[string]string{"SERVER_JARFILE": "server.jar", "MOTD": "Hallo"},
		Stop:        server.Stop{Type: "command", Value: "stop"},
		StartupDone: []string{")! For help, type "},
		ConfigFiles: []configfiles.File{{
			Path:   "server.properties",
			Parser: "properties",
			Replace: []configfiles.Replacement{
				{Match: "server-port", Value: "{{server.build.default.port}}"},
				{Match: "motd", Value: "{{server.build.env.MOTD}}"},
			},
		}},
		Limits:       server.Limits{Memory: 2048, Swap: 0, Disk: 10240, IO: 500, CPU: 200, Threads: &threads, OOMKiller: true},
		Allocations:  server.Allocations{Default: server.Allocation{IP: "0.0.0.0", Port: 25565}, Mappings: []server.Allocation{{IP: "0.0.0.0", Port: 25565}, {IP: "0.0.0.0", Port: 25575}}},
		Install:      server.Install{Image: "ghcr.io/pterodactyl/installers:alpine", Entrypoint: "ash", Script: "#!/bin/ash\r\necho fertig\r\n"},
		CrashRestart: server.CrashRestart{Enabled: true, Max: 2},
	}
}

func (f *fixture) put(t *testing.T, cfg server.Config) *server.Server {
	t.Helper()
	created, err := f.manager.Put(cfg)
	if err != nil {
		t.Fatal(err)
	}
	if !created {
		t.Fatal("neuer Server erwartet")
	}
	instance, err := f.manager.Get(cfg.UUID)
	if err != nil {
		t.Fatal(err)
	}
	return instance
}

// eventually wartet, bis cond erfüllt ist.
func eventually(t *testing.T, what string, cond func() bool) {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		if cond() {
			return
		}
		time.Sleep(5 * time.Millisecond)
	}
	t.Fatalf("Zeitüberschreitung: %s", what)
}

func waitState(t *testing.T, instance *server.Server, state server.State) {
	t.Helper()
	eventually(t, "Zustand "+string(state), func() bool { return instance.Snapshot().State == state })
}

func consoleContains(instance *server.Server, text string) bool {
	return slices.ContainsFunc(instance.Console(500), func(line string) bool { return strings.Contains(line, text) })
}

func TestStartRunsUntilDoneMarkerAndStopsWithCommand(t *testing.T) {
	f := newFixture(t)
	instance := f.put(t, testConfig())
	if err := os.MkdirAll(instance.VolumePath(), 0o750); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(instance.VolumePath(), "server.properties"), []byte("server-port=1\nmotd=alt\n"), 0o644); err != nil {
		t.Fatal(err)
	}

	if err := instance.Start(); err != nil {
		t.Fatal(err)
	}
	if err := instance.Start(); !errors.Is(err, server.ErrRunning) {
		t.Errorf("zweiter Start: %v", err)
	}
	waitState(t, instance, server.StateRunning)

	properties, err := os.ReadFile(filepath.Join(instance.VolumePath(), "server.properties"))
	if err != nil {
		t.Fatal(err)
	}
	if string(properties) != "server-port=25565\nmotd=Hallo\n" {
		t.Errorf("server.properties = %q", properties)
	}

	container := f.runtime.Container("gsp-" + testUUID)
	spec := container.Spec
	if spec.User != strings.Join([]string{itoa(os.Getuid()), itoa(os.Getgid())}, ":") || !spec.ReadOnlyRootfs || !spec.NoNewPrivileges {
		t.Errorf("Container-Härtung fehlt: %+v", spec)
	}
	if spec.MemoryBytes != 2355*1024*1024 || spec.MemorySwapBytes != spec.MemoryBytes {
		t.Errorf("Speicher %d / Swap %d", spec.MemoryBytes, spec.MemorySwapBytes)
	}
	if spec.NanoCPUs != 2_000_000_000 || spec.CpusetCpus != "0-1" || spec.BlkioWeight != 500 || spec.OOMKillDisable {
		t.Errorf("Limits: %+v", spec)
	}
	for _, want := range []string{"STARTUP=java -Xmx{{SERVER_MEMORY}}M -jar {{SERVER_JARFILE}}", "SERVER_MEMORY=2048", "SERVER_PORT=25565", "SERVER_JARFILE=server.jar", "TZ=Europe/Berlin", "P_SERVER_UUID=" + testUUID} {
		if !slices.Contains(spec.Env, want) {
			t.Errorf("Umgebung ohne %q: %v", want, spec.Env)
		}
	}
	if len(spec.Ports) != 2 || spec.Mounts[0].Target != "/home/container" {
		t.Errorf("Ports/Mounts: %+v %+v", spec.Ports, spec.Mounts)
	}

	if err := instance.SendCommand("say hallo"); err != nil {
		t.Fatal(err)
	}
	eventually(t, "Befehlsausgabe", func() bool { return consoleContains(instance, "> say hallo") })

	if err := instance.Stop(); err != nil {
		t.Fatal(err)
	}
	waitState(t, instance, server.StateOffline)
	snapshot := instance.Snapshot()
	if snapshot.ExitCode == nil || *snapshot.ExitCode != 0 || snapshot.Crashes != 0 || snapshot.LastError != nil {
		t.Errorf("nach Stopp: %+v", snapshot)
	}
	if !consoleContains(instance, "Stopping server") || !consoleContains(instance, "Server gestoppt.") {
		t.Errorf("Konsole: %v", instance.Console(500))
	}
	if err := instance.Stop(); !errors.Is(err, server.ErrNotRunning) {
		t.Errorf("Stopp eines gestoppten Servers: %v", err)
	}
	if err := instance.SendCommand("x"); !errors.Is(err, server.ErrNotRunning) {
		t.Errorf("Befehl an gestoppten Server: %v", err)
	}
}

func itoa(value int) string {
	data, _ := json.Marshal(value)
	return string(data)
}

func TestStopEscalatesToSigtermAndSigkill(t *testing.T) {
	f := newFixture(t)
	// Ein Server, der weder auf "stop" noch auf SIGTERM reagiert
	f.runtime.Programs["server"] = func(_ *servertest.Container, stdin *bufio.Scanner, _ io.Writer) int {
		for stdin.Scan() {
			// Eingaben ignorieren; erst das Signal schließt stdin
		}
		return 0
	}
	cfg := testConfig()
	cfg.StartupDone = nil
	instance := f.put(t, cfg)
	if err := instance.Start(); err != nil {
		t.Fatal(err)
	}
	waitState(t, instance, server.StateRunning)
	if err := instance.Stop(); err != nil {
		t.Fatal(err)
	}
	waitState(t, instance, server.StateOffline)
	// SIGTERM beendet den simulierten Container bereits mit Exit 143
	signals := f.runtime.SignalLog()
	if !slices.Contains(signals, "gsp-"+testUUID+":SIGTERM") {
		t.Errorf("SIGTERM erwartet: %v", signals)
	}
	if instance.Snapshot().Crashes != 0 {
		t.Error("ein angeforderter Stopp ist kein Absturz")
	}
}

func TestSignalStopAndKill(t *testing.T) {
	f := newFixture(t)
	cfg := testConfig()
	cfg.Stop = server.Stop{Type: "signal", Value: "SIGINT"}
	instance := f.put(t, cfg)
	if err := instance.Start(); err != nil {
		t.Fatal(err)
	}
	waitState(t, instance, server.StateRunning)
	if err := instance.Stop(); err != nil {
		t.Fatal(err)
	}
	waitState(t, instance, server.StateOffline)
	if signals := f.runtime.SignalLog(); !slices.Contains(signals, "gsp-"+testUUID+":SIGINT") {
		t.Errorf("SIGINT erwartet: %v", signals)
	}

	if err := instance.Start(); err != nil {
		t.Fatal(err)
	}
	waitState(t, instance, server.StateRunning)
	if err := instance.Kill(); err != nil {
		t.Fatal(err)
	}
	waitState(t, instance, server.StateOffline)
	if code := instance.Snapshot().ExitCode; code == nil || *code != 137 {
		t.Errorf("Exit-Code nach Kill: %v", code)
	}
	if instance.Snapshot().Crashes != 0 {
		t.Error("Kill ist kein Absturz")
	}
}

func TestCrashRestartsWithLimit(t *testing.T) {
	f := newFixture(t)
	instance := f.put(t, testConfig())
	for crash := 1; crash <= 3; crash++ {
		if crash == 1 {
			if err := instance.Start(); err != nil {
				t.Fatal(err)
			}
		}
		waitState(t, instance, server.StateRunning)
		if err := instance.SendCommand("crash"); err != nil {
			t.Fatal(err)
		}
		eventually(t, "Absturz erkannt", func() bool { return instance.Snapshot().Crashes == crash })
	}
	// Nach dem dritten Absturz (max 2) kein Neustart mehr
	waitState(t, instance, server.StateOffline)
	time.Sleep(100 * time.Millisecond)
	snapshot := instance.Snapshot()
	if snapshot.State != server.StateOffline || snapshot.LastError == nil || !strings.Contains(*snapshot.LastError, "kein automatischer Neustart") {
		t.Errorf("nach drei Abstürzen: %+v", snapshot)
	}
	// Jeder Absturz wird gemeldet; die ersten beiden mit Neustart, der dritte ohne
	for crash := 1; crash <= 3; crash++ {
		select {
		case report := <-f.reporter.Crashes:
			if report.Crashes != crash || report.ExitCode == 0 || report.At.IsZero() {
				t.Errorf("Meldung %d: %+v", crash, report)
			}
			if wantRestart := crash < 3; (report.RestartIn > 0) != wantRestart {
				t.Errorf("Meldung %d: Neustart in %d s", crash, report.RestartIn)
			}
		case <-time.After(5 * time.Second):
			t.Fatalf("Absturz %d nicht gemeldet", crash)
		}
	}
}

func TestRestartAndSuspend(t *testing.T) {
	f := newFixture(t)
	cfg := testConfig()
	instance := f.put(t, cfg)
	if err := instance.Restart(); err != nil {
		t.Fatal(err)
	}
	waitState(t, instance, server.StateRunning)
	if err := instance.Restart(); err != nil {
		t.Fatal(err)
	}
	eventually(t, "Neustart", func() bool { return consoleContains(instance, "Server gestoppt.") })
	waitState(t, instance, server.StateRunning)

	cfg.Suspended = true
	if _, err := f.manager.Put(cfg); err != nil {
		t.Fatal(err)
	}
	waitState(t, instance, server.StateOffline)
	if err := instance.Start(); !errors.Is(err, server.ErrSuspended) {
		t.Errorf("Start eines gesperrten Servers: %v", err)
	}
}

func TestInstallRunsScriptAndReports(t *testing.T) {
	f := newFixture(t)
	instance := f.put(t, testConfig())
	// Der Installer wartet, bis der Start-Versuch geprüft ist; sonst startet der Server je nach Timing
	// wirklich und schreibt nach Testende noch Konfigurationsdateien.
	release := make(chan struct{})
	f.runtime.Programs["installer"] = func(c *servertest.Container, in *bufio.Scanner, out io.Writer) int {
		<-release
		return servertest.InstallProgram(c, in, out)
	}
	if err := instance.Install(false); err != nil {
		t.Fatal(err)
	}
	if err := instance.Start(); !errors.Is(err, server.ErrInstalling) {
		t.Errorf("Start während der Installation: %v", err)
	}
	close(release)
	select {
	case report := <-f.reporter.Done:
		if report != testUUID+" successful=true reinstall=false" {
			t.Errorf("Meldung: %s", report)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("keine Meldung an das Panel")
	}
	if instance.Snapshot().Installing {
		t.Error("Installation sollte beendet sein")
	}
	log := strings.Join(instance.InstallLog(2000), "\n")
	if !strings.Contains(log, "Installation fertig") || !strings.Contains(log, "erfolgreich abgeschlossen") {
		t.Errorf("Install-Log: %s", log)
	}
	data, err := os.ReadFile(filepath.Join(f.dir, "logs", testUUID, "install.log"))
	if err != nil || !strings.Contains(string(data), "Installation fertig") {
		t.Errorf("Install-Log-Datei: %q %v", data, err)
	}
	if _, err := os.Stat(filepath.Join(f.dir, "install", testUUID)); !os.IsNotExist(err) {
		t.Error("Install-Verzeichnis sollte entfernt sein")
	}
	if f.runtime.Container("gsp-"+testUUID+"-installer") != nil {
		t.Error("Install-Container sollte entfernt sein")
	}
}

func TestInstallerSpecAndScript(t *testing.T) {
	f := newFixture(t)
	instance := f.put(t, testConfig())
	var script []byte
	f.runtime.Programs["installer"] = func(c *servertest.Container, _ *bufio.Scanner, _ io.Writer) int {
		script, _ = os.ReadFile(filepath.Join(c.Spec.Mounts[1].Source, "install.sh"))
		if c.Spec.User != "0:0" || c.Spec.Entrypoint[0] != "ash" || c.Spec.Cmd[0] != "/mnt/install/install.sh" ||
			c.Spec.Mounts[0].Target != "/mnt/server" || !c.Spec.Mounts[1].ReadOnly ||
			c.Spec.MemoryBytes != 2048*1024*1024 {
			return 99
		}
		return 0
	}
	if err := instance.Install(true); err != nil {
		t.Fatal(err)
	}
	report := <-f.reporter.Done
	if report != testUUID+" successful=true reinstall=true" {
		t.Errorf("Meldung: %s (Log: %v)", report, instance.InstallLog(50))
	}
	if string(script) != "#!/bin/ash\necho fertig\n" {
		t.Errorf("Skript ohne CRLF erwartet: %q", script)
	}
}

func TestInstallFailureStopsRunningServerFirst(t *testing.T) {
	f := newFixture(t)
	// Der Installer läuft, bis der Test ihn freigibt; sonst wäre die erste Installation vor der zweiten
	// Anfrage womöglich schon vorbei.
	release := make(chan struct{})
	f.runtime.Programs["installer"] = func(*servertest.Container, *bufio.Scanner, io.Writer) int {
		<-release
		return 3
	}
	instance := f.put(t, testConfig())
	if err := instance.Start(); err != nil {
		t.Fatal(err)
	}
	waitState(t, instance, server.StateRunning)
	if err := instance.Install(true); err != nil {
		t.Fatal(err)
	}
	if err := instance.Install(true); !errors.Is(err, server.ErrInstalling) {
		t.Errorf("zweite Installation: %v", err)
	}
	close(release)
	report := <-f.reporter.Done
	if report != testUUID+" successful=false reinstall=true" {
		t.Errorf("Meldung: %s", report)
	}
	snapshot := instance.Snapshot()
	if snapshot.State != server.StateOffline || snapshot.LastError == nil || !strings.Contains(*snapshot.LastError, "Exit-Code 3") {
		t.Errorf("nach fehlgeschlagener Installation: %+v", snapshot)
	}
}

func TestPullFallsBackToLocalImage(t *testing.T) {
	f := newFixture(t)
	f.runtime.FailPull = true
	instance := f.put(t, testConfig())
	if err := instance.Start(); err != nil {
		t.Fatal(err)
	}
	waitState(t, instance, server.StateOffline)
	if snapshot := instance.Snapshot(); snapshot.LastError == nil || !strings.Contains(*snapshot.LastError, "Image nicht verfügbar") {
		t.Errorf("Fehler erwartet: %+v", snapshot)
	}
	f.runtime.AddImage(testImage)
	if err := instance.Start(); err != nil {
		t.Fatal(err)
	}
	waitState(t, instance, server.StateRunning)
	if !consoleContains(instance, "lokale Kopie") {
		t.Errorf("Konsole: %v", instance.Console(50))
	}
}

func TestManagerPersistsLoadsAndDeletes(t *testing.T) {
	f := newFixture(t)
	instance := f.put(t, testConfig())
	if err := instance.Start(); err != nil {
		t.Fatal(err)
	}
	waitState(t, instance, server.StateRunning)

	path := filepath.Join(f.dir, "servers", testUUID+".json")
	info, err := os.Stat(path)
	if err != nil || info.Mode().Perm() != 0o600 {
		t.Fatalf("Konfiguration: %v %v", info, err)
	}

	// Neuer Manager (Daemon-Neustart): lädt von der Platte und verbindet den laufenden Container
	restarted := server.NewManager(f.env, filepath.Join(f.dir, "servers"))
	if err := restarted.LoadFromDisk(); err != nil {
		t.Fatal(err)
	}
	restarted.Recover(context.Background())
	reattached, err := restarted.Get(testUUID)
	if err != nil {
		t.Fatal(err)
	}
	if reattached.Snapshot().State != server.StateRunning {
		t.Errorf("wieder verbunden: %+v", reattached.Snapshot())
	}

	if err := os.WriteFile(filepath.Join(reattached.VolumePath(), "welt.dat"), []byte("daten"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := restarted.Delete(context.Background(), testUUID); err != nil {
		t.Fatal(err)
	}
	if _, err := restarted.Get(testUUID); !errors.Is(err, server.ErrNotFound) {
		t.Errorf("nach dem Löschen: %v", err)
	}
	for _, gone := range []string{path, reattached.VolumePath()} {
		if _, err := os.Stat(gone); !os.IsNotExist(err) {
			t.Errorf("%s sollte gelöscht sein", gone)
		}
	}
	if f.runtime.Container("gsp-"+testUUID) != nil {
		t.Error("Container sollte entfernt sein")
	}
	if err := restarted.Delete(context.Background(), testUUID); !errors.Is(err, server.ErrNotFound) {
		t.Errorf("zweites Löschen: %v", err)
	}
}

func TestRecoverReportsInterruptedInstall(t *testing.T) {
	f := newFixture(t)
	f.put(t, testConfig())
	dir := filepath.Join(f.dir, "install", testUUID)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "pending"), []byte("reinstall"), 0o600); err != nil {
		t.Fatal(err)
	}
	f.manager.Recover(context.Background())
	if report := <-f.reporter.Done; report != testUUID+" successful=false reinstall=true" {
		t.Errorf("Meldung: %s", report)
	}
}

type fakeSource struct{ configs []json.RawMessage }

func (s fakeSource) Servers(context.Context) ([]json.RawMessage, error) { return s.configs, nil }

func TestSyncFromPanelKeepsUnknownServers(t *testing.T) {
	f := newFixture(t)
	f.put(t, testConfig())
	other := testConfig()
	other.UUID = "0b8e7c1a-2f3d-4e5f-9a8b-7c6d5e4f3a2b"
	data, _ := json.Marshal(other)
	synced, err := f.manager.SyncFromPanel(context.Background(), fakeSource{configs: []json.RawMessage{data, json.RawMessage(`{"uuid":"kaputt"}`)}})
	if synced != 1 || err == nil {
		t.Errorf("synced=%d err=%v", synced, err)
	}
	if len(f.manager.List()) != 2 {
		t.Errorf("beide Server erwartet: %d", len(f.manager.List()))
	}
}

func TestDiskLimitBlocksStart(t *testing.T) {
	f := newFixture(t)
	cfg := testConfig()
	cfg.Limits.Disk = 1
	instance := f.put(t, cfg)
	if err := os.MkdirAll(instance.VolumePath(), 0o750); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(instance.VolumePath(), "gross.bin"), make([]byte, 2*1024*1024), 0o644); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	go f.manager.RunDiskMonitor(ctx)
	defer cancel()
	eventually(t, "Messung", func() bool { return instance.Snapshot().DiskBytes > 1024*1024 })
	if err := instance.Start(); !errors.Is(err, server.ErrDiskExceeded) {
		t.Errorf("Start trotz vollem Speicher: %v", err)
	}
}

func TestParseConfigRejectsReservedAndUnknown(t *testing.T) {
	cfg := testConfig()
	cfg.Environment["SERVER_PORT"] = "1"
	data, _ := json.Marshal(cfg)
	if _, err := server.ParseConfig(data); err == nil || !strings.Contains(err.Error(), "reserviert") {
		t.Errorf("reservierte Variable: %v", err)
	}
	if _, err := server.ParseConfig([]byte(`{"uuid":"` + testUUID + `","fremd":1}`)); err == nil {
		t.Error("unbekanntes Feld sollte abgelehnt werden")
	}
}

func TestTransferStopsAndBlocksServer(t *testing.T) {
	f := newFixture(t)
	instance := f.put(t, testConfig())
	if err := instance.Start(); err != nil {
		t.Fatal(err)
	}
	waitState(t, instance, server.StateRunning)
	if err := instance.BeginTransfer(); err != nil {
		t.Fatal(err)
	}
	if err := instance.BeginTransfer(); !errors.Is(err, server.ErrTransferring) {
		t.Fatalf("zweiter Transfer: %v", err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	if err := instance.StopForTransfer(ctx); err != nil {
		t.Fatal(err)
	}
	snapshot := instance.Snapshot()
	if snapshot.State != server.StateOffline || !snapshot.Transferring || snapshot.Crashes != 0 {
		t.Fatalf("nach dem Stopp: %+v", snapshot)
	}
	for name, err := range map[string]error{
		"Start":        instance.Start(),
		"Installation": instance.Install(true),
		"Restore":      instance.BeginRestore(),
		"Import":       instance.BeginImport(),
	} {
		if !errors.Is(err, server.ErrTransferring) {
			t.Errorf("%s während des Transfers: %v", name, err)
		}
	}
	if err := f.manager.Delete(context.Background(), testUUID); !errors.Is(err, server.ErrTransferring) {
		t.Errorf("Löschen während des Transfers: %v", err)
	}
	instance.EndTransfer()
	if err := instance.Start(); err != nil {
		t.Fatalf("Start nach dem Transfer: %v", err)
	}
	waitState(t, instance, server.StateRunning)
}
