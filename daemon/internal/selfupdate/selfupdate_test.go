package selfupdate

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"io"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

type fakePanel map[string][]byte

func (p fakePanel) DaemonFile(_ context.Context, name string) (io.ReadCloser, error) {
	data, ok := p[name]
	if !ok {
		return nil, errors.New("nicht gefunden")
	}
	return io.NopCloser(bytes.NewReader(data)), nil
}

func fileOf(name string, data []byte) File {
	sum := sha256.Sum256(data)
	return File{Name: name, SHA256: hex.EncodeToString(sum[:]), Size: int64(len(data))}
}

func newUpdater(t *testing.T, panel fakePanel) *Updater {
	t.Helper()
	dir := t.TempDir()
	trigger := filepath.Join(dir, "gsp-daemon-update.path")
	if err := os.WriteFile(trigger, nil, 0o644); err != nil {
		t.Fatal(err)
	}
	return &Updater{
		Dir:         filepath.Join(dir, "update"),
		Current:     "1.0.0",
		Fetch:       panel,
		Platform:    "linux-amd64",
		TriggerUnit: trigger,
		RunVersion: func(_ context.Context, binary string) (string, error) {
			data, err := os.ReadFile(binary)
			return "gsp-daemon " + strings.TrimSpace(string(data)) + " (API-Version 4)\n", err
		},
	}
}

func waitFor(t *testing.T, u *Updater, state string) Status {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		status := u.Status()
		if status.State == state {
			return status
		}
		time.Sleep(5 * time.Millisecond)
	}
	t.Fatalf("Zustand %s nicht erreicht: %+v", state, u.Status())
	return Status{}
}

// waitStaged wartet, bis das Update vollständig vorbereitet ist: Der Status "staged" steht vor der Datei
// ready (sie startet die Installation), beides zusammen heißt, dass Start fertig ist.
func waitStaged(t *testing.T, u *Updater) {
	t.Helper()
	waitFor(t, u, StateStaged)
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		if _, err := os.Stat(filepath.Join(u.Dir, readyFile)); err == nil {
			return
		}
		time.Sleep(5 * time.Millisecond)
	}
	t.Fatal("Datei ready wurde nicht angelegt")
}

func TestStageDownloadsAndVerifies(t *testing.T) {
	binary := []byte("2.0.0")
	unit := []byte("[Unit]\nDescription=neu\n")
	panel := fakePanel{"gsp-daemon-linux-amd64": binary, "gsp-daemon.service": unit}
	u := newUpdater(t, panel)
	manifest := Manifest{
		Version:  "2.0.0",
		Binaries: map[string]File{"linux-amd64": fileOf("gsp-daemon-linux-amd64", binary)},
		Service:  &File{Name: "gsp-daemon.service", SHA256: fileOf("x", unit).SHA256, Size: int64(len(unit))},
	}
	if _, err := u.Start(manifest); err != nil {
		t.Fatal(err)
	}
	waitStaged(t, u)
	if _, err := os.Stat(filepath.Join(u.Dir, readyFile)); err != nil {
		t.Errorf("Auslöser fehlt: %v", err)
	}
	if _, err := u.Start(manifest); !errors.Is(err, ErrBusy) {
		t.Errorf("zweites Update: %v", err)
	}
}

func TestStageRejects(t *testing.T) {
	binary := []byte("2.0.0")
	good := fileOf("gsp-daemon-linux-amd64", binary)

	u := newUpdater(t, fakePanel{"gsp-daemon-linux-amd64": binary})
	if _, err := u.Start(Manifest{Version: "1.0.0", Binaries: map[string]File{"linux-amd64": good}}); !errors.Is(err, ErrSameVersion) {
		t.Errorf("gleiche Version: %v", err)
	}
	if _, err := u.Start(Manifest{Version: "2.0.0", Binaries: map[string]File{"linux-arm64": good}}); !errors.Is(err, ErrNoBinary) {
		t.Errorf("fremde Architektur: %v", err)
	}
	if _, err := u.Start(Manifest{Version: "../x", Binaries: map[string]File{"linux-amd64": good}}); !errors.Is(err, ErrInvalid) {
		t.Errorf("ungültige Version: %v", err)
	}

	// Falsche Prüfsumme
	bad := good
	bad.SHA256 = strings.Repeat("0", 64)
	if _, err := u.Start(Manifest{Version: "2.0.0", Binaries: map[string]File{"linux-amd64": bad}}); err != nil {
		t.Fatal(err)
	}
	if status := waitFor(t, u, StateFailed); !strings.Contains(status.Message, "Prüfsumme") {
		t.Errorf("Meldung: %q", status.Message)
	}

	// Binary meldet eine andere Version
	other := []byte("3.0.0")
	u = newUpdater(t, fakePanel{"bin": other})
	if _, err := u.Start(Manifest{Version: "2.0.0", Binaries: map[string]File{"linux-amd64": fileOf("bin", other)}}); err != nil {
		t.Fatal(err)
	}
	if status := waitFor(t, u, StateFailed); !strings.Contains(status.Message, "3.0.0") {
		t.Errorf("Meldung: %q", status.Message)
	}

	// Ohne Update-Dienst
	u = newUpdater(t, fakePanel{})
	u.TriggerUnit = filepath.Join(t.TempDir(), "fehlt")
	if _, err := u.Start(Manifest{Version: "2.0.0", Binaries: map[string]File{"linux-amd64": good}}); !errors.Is(err, ErrUnavailable) {
		t.Errorf("ohne Dienst: %v", err)
	}
}

type recorder struct {
	mu       sync.Mutex
	commands []string
	// failActive: "systemctl is-active" schlägt so oft fehl
	failActive int
}

func (r *recorder) run(_ context.Context, name string, args ...string) (string, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	command := strings.Join(append([]string{filepath.Base(name)}, args...), " ")
	r.commands = append(r.commands, command)
	if strings.HasPrefix(command, "systemctl is-active") && r.failActive > 0 {
		r.failActive--
		return "", errors.New("inactive")
	}
	return "", nil
}

func stagedSetup(t *testing.T, withUnit bool) (*Updater, ApplyOptions) {
	t.Helper()
	binary := []byte("2.0.0")
	unit := []byte("[Unit]\nDescription=neu\n")
	panel := fakePanel{"bin": binary, "unit": unit}
	u := newUpdater(t, panel)
	manifest := Manifest{Version: "2.0.0", Binaries: map[string]File{"linux-amd64": fileOf("bin", binary)}}
	if withUnit {
		service := fileOf("unit", unit)
		manifest.Service = &service
	}
	if _, err := u.Start(manifest); err != nil {
		t.Fatal(err)
	}
	waitStaged(t, u)
	root := t.TempDir()
	options := ApplyOptions{
		Dir:        u.Dir,
		ConfigPath: "/etc/gsp/config.yml",
		BinaryPath: filepath.Join(root, "gsp-daemon"),
		UnitPath:   filepath.Join(root, "gsp-daemon.service"),
		Service:    "gsp-daemon",
	}
	if err := os.WriteFile(options.BinaryPath, []byte("1.0.0"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(options.UnitPath, []byte("[Unit]\nDescription=alt\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	return u, options
}

func TestApplyInstallsAndRestarts(t *testing.T) {
	u, options := stagedSetup(t, true)
	rec := &recorder{}
	options.Run = rec.run
	if err := Apply(context.Background(), options); err != nil {
		t.Fatal(err)
	}
	if data, _ := os.ReadFile(options.BinaryPath); string(data) != "2.0.0" {
		t.Errorf("Binary: %q", data)
	}
	if data, _ := os.ReadFile(options.UnitPath); !strings.Contains(string(data), "neu") {
		t.Errorf("Unit: %q", data)
	}
	want := []string{"gsp-daemon.new -config /etc/gsp/config.yml check-config", "systemctl daemon-reload", "systemctl restart gsp-daemon", "systemctl is-active --quiet gsp-daemon"}
	if strings.Join(rec.commands, "|") != strings.Join(want, "|") {
		t.Errorf("Befehle: %q", rec.commands)
	}
	if status := ReadStatus(u.Dir); status.State != StateSucceeded || status.Version != "2.0.0" {
		t.Errorf("Status: %+v", status)
	}
	for _, name := range []string{readyFile, pendingFile, binaryFile, serviceFile} {
		if _, err := os.Stat(filepath.Join(u.Dir, name)); !errors.Is(err, os.ErrNotExist) {
			t.Errorf("%s noch vorhanden", name)
		}
	}
	// Ein zweiter Lauf ohne vorbereitetes Update tut nichts.
	if err := Apply(context.Background(), options); err != nil {
		t.Errorf("leerer Lauf: %v", err)
	}
}

func TestApplyRollsBack(t *testing.T) {
	u, options := stagedSetup(t, true)
	rec := &recorder{failActive: 1}
	options.Run = rec.run
	if err := Apply(context.Background(), options); err == nil {
		t.Fatal("Fehler erwartet")
	}
	if data, _ := os.ReadFile(options.BinaryPath); string(data) != "1.0.0" {
		t.Errorf("Binary nicht zurückgesetzt: %q", data)
	}
	if data, _ := os.ReadFile(options.UnitPath); !strings.Contains(string(data), "alt") {
		t.Errorf("Unit nicht zurückgesetzt: %q", data)
	}
	if status := ReadStatus(u.Dir); status.State != StateFailed || !strings.Contains(status.Message, "alte Version") {
		t.Errorf("Status: %+v", status)
	}
}

func TestApplyRejectsTamperedBinary(t *testing.T) {
	u, options := stagedSetup(t, false)
	if err := os.WriteFile(filepath.Join(u.Dir, binaryFile), []byte("böse"), 0o755); err != nil {
		t.Fatal(err)
	}
	rec := &recorder{}
	options.Run = rec.run
	if err := Apply(context.Background(), options); err == nil {
		t.Fatal("Fehler erwartet")
	}
	if len(rec.commands) != 0 {
		t.Errorf("trotzdem ausgeführt: %q", rec.commands)
	}
	if data, _ := os.ReadFile(options.BinaryPath); string(data) != "1.0.0" {
		t.Errorf("Binary verändert: %q", data)
	}
}
