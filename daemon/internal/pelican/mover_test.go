package pelican

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"sync"
	"syscall"
	"testing"
	"time"

	"github.com/lostevo/gameserverpanel/daemon/internal/server"
)

const testUUID = "0f1e2d3c-4b5a-4968-8776-655443322110"

type fakeTarget struct {
	path  string
	mu    sync.Mutex
	busy  bool
	block error
}

func (f *fakeTarget) VolumePath() string { return f.path }

func (f *fakeTarget) BeginImport() error {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.block != nil {
		return f.block
	}
	f.busy = true
	return nil
}

func (f *fakeTarget) EndImport() {
	f.mu.Lock()
	f.busy = false
	f.mu.Unlock()
}

type fakeContainers struct{ state server.ContainerState }

func (f fakeContainers) InspectContainer(context.Context, string) (server.ContainerState, error) {
	return f.state, nil
}

type fixture struct {
	mover      *Mover
	target     *fakeTarget
	source     string
	stateDir   string
	containers *fakeContainers
}

func newFixture(t *testing.T) *fixture {
	t.Helper()
	base := t.TempDir()
	f := &fixture{
		target:     &fakeTarget{path: filepath.Join(base, "gsp", "volumes", testUUID)},
		source:     filepath.Join(base, "pelican", "volumes"),
		stateDir:   filepath.Join(base, "gsp", "imports"),
		containers: &fakeContainers{state: server.ContainerState{Exists: true}},
	}
	if err := os.MkdirAll(filepath.Join(f.source, testUUID, "garrysmod", "addons"), 0o755); err != nil {
		t.Fatal(err)
	}
	writeFile(t, filepath.Join(f.source, testUUID, "server.cfg"), "hostname Test\n", 0o640)
	writeFile(t, filepath.Join(f.source, testUUID, "garrysmod", "addons", "big.gma"), string(make([]byte, 100_000)), 0o600)
	if err := os.Symlink("server.cfg", filepath.Join(f.source, testUUID, "link.cfg")); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(filepath.Join(f.source, testUUID, "garrysmod"), 0o750); err != nil {
		t.Fatal(err)
	}
	if err := os.Lchown(filepath.Join(f.source, testUUID), 4321, 4321); err != nil {
		t.Skip("chown nicht möglich (Tests brauchen root):", err)
	}
	f.mover = f.newMover(t)
	return f
}

func (f *fixture) newMover(t *testing.T) *Mover {
	t.Helper()
	mover, err := New(Options{
		SourceDir:  f.source,
		StateDir:   f.stateDir,
		Lookup:     func(uuid string) (Target, error) { return f.lookup(uuid) },
		Containers: f.containers,
		UID:        1234,
		GID:        1235,
	})
	if err != nil {
		t.Fatal(err)
	}
	return mover
}

func (f *fixture) lookup(uuid string) (Target, error) {
	if uuid != testUUID {
		return nil, server.ErrNotFound
	}
	return f.target, nil
}

func writeFile(t *testing.T, path, content string, perm os.FileMode) {
	t.Helper()
	if err := os.WriteFile(path, []byte(content), perm); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(path, perm); err != nil {
		t.Fatal(err)
	}
}

func (f *fixture) waitFor(t *testing.T, state string) Status {
	t.Helper()
	deadline := time.Now().Add(10 * time.Second)
	for {
		f.mover.Wait()
		status, err := f.mover.Status(context.Background(), testUUID)
		if err != nil {
			t.Fatal(err)
		}
		if status.State == state || time.Now().After(deadline) {
			if status.State != state {
				t.Fatalf("Zustand %q statt %q (Fehler: %v)", status.State, state, status.Error)
			}
			return status
		}
		time.Sleep(10 * time.Millisecond)
	}
}

func owner(t *testing.T, path string) (int, int) {
	t.Helper()
	info, err := os.Lstat(path)
	if err != nil {
		t.Fatal(err)
	}
	return ownerOf(info)
}

func assertTree(t *testing.T, root string, uid, gid int) {
	t.Helper()
	data, err := os.ReadFile(filepath.Join(root, "server.cfg"))
	if err != nil || string(data) != "hostname Test\n" {
		t.Fatalf("server.cfg: %q, %v", data, err)
	}
	info, err := os.Stat(filepath.Join(root, "garrysmod", "addons", "big.gma"))
	if err != nil || info.Size() != 100_000 || info.Mode().Perm() != 0o600 {
		t.Fatalf("big.gma: %v, %v", info, err)
	}
	if info, err := os.Stat(filepath.Join(root, "garrysmod")); err != nil || info.Mode().Perm() != 0o750 {
		t.Fatalf("garrysmod: %v, %v", info, err)
	}
	if link, err := os.Readlink(filepath.Join(root, "link.cfg")); err != nil || link != "server.cfg" {
		t.Fatalf("Symlink: %q, %v", link, err)
	}
	for _, rel := range []string{".", "server.cfg", "link.cfg", "garrysmod/addons/big.gma"} {
		if u, g := owner(t, filepath.Join(root, rel)); u != uid || g != gid {
			t.Fatalf("%s gehört %d:%d statt %d:%d", rel, u, g, uid, gid)
		}
	}
}

func TestImportAndRevertByRename(t *testing.T) {
	f := newFixture(t)
	ctx := context.Background()

	status, err := f.mover.Status(ctx, testUUID)
	if err != nil || status.State != StateNone || !status.Source.Exists || status.Source.Container != ContainerStopped {
		t.Fatalf("Status vor dem Import: %+v, %v", status, err)
	}
	if _, err := f.mover.Start(ctx, testUUID, DirectionImport); err != nil {
		t.Fatal(err)
	}
	status = f.waitFor(t, StateImported)
	if status.Method == nil || *status.Method != MethodRename || status.Error != nil {
		t.Fatalf("Status nach dem Import: %+v", status)
	}
	if status.Source.Exists {
		t.Fatal("Pelican-Ordner existiert noch")
	}
	assertTree(t, f.target.path, 1234, 1235)
	if f.target.busy {
		t.Fatal("Server ist nach dem Umzug noch reserviert")
	}

	if _, err := f.mover.Start(ctx, testUUID, DirectionImport); !errors.Is(err, ErrInvalidState) {
		t.Fatalf("zweiter Import: %v", err)
	}
	if _, err := f.mover.Start(ctx, testUUID, DirectionRevert); err != nil {
		t.Fatal(err)
	}
	f.waitFor(t, StateNone)
	assertTree(t, filepath.Join(f.source, testUUID), 4321, 4321)
	if _, err := os.Stat(f.target.path); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("Volume existiert noch: %v", err)
	}
}

func TestImportFromPterodactylAndBack(t *testing.T) {
	f := newFixture(t)
	ctx := context.Background()
	// Der Server liegt bei Pterodactyl, nicht bei Pelican
	pterodactyl := filepath.Join(filepath.Dir(filepath.Dir(f.source)), "pterodactyl", "volumes")
	if err := os.MkdirAll(filepath.Dir(pterodactyl), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.Rename(f.source, pterodactyl); err != nil {
		t.Fatal(err)
	}
	mover, err := New(Options{
		SourceDir:          f.source,
		FallbackSourceDirs: []string{pterodactyl},
		StateDir:           f.stateDir,
		Lookup:             func(uuid string) (Target, error) { return f.lookup(uuid) },
		Containers:         f.containers,
		UID:                1234,
		GID:                1235,
	})
	if err != nil {
		t.Fatal(err)
	}
	f.mover = mover

	status, err := mover.Status(ctx, testUUID)
	if err != nil || !status.Source.Exists || status.Source.Path != filepath.Join(pterodactyl, testUUID) {
		t.Fatalf("Quelle: %+v, %v", status, err)
	}
	if _, err := mover.Start(ctx, testUUID, DirectionImport); err != nil {
		t.Fatal(err)
	}
	f.waitFor(t, StateImported)
	assertTree(t, f.target.path, 1234, 1235)

	// Zurück an denselben Ort, obwohl der Ordner dort jetzt fehlt
	if _, err := mover.Start(ctx, testUUID, DirectionRevert); err != nil {
		t.Fatal(err)
	}
	f.waitFor(t, StateNone)
	assertTree(t, filepath.Join(pterodactyl, testUUID), 4321, 4321)
	if _, err := os.Stat(filepath.Join(f.source, testUUID)); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("unter Pelican gelandet: %v", err)
	}
}

func TestImportCopiesAcrossFilesystems(t *testing.T) {
	f := newFixture(t)
	f.mover.rename = func(string, string) error { return &os.LinkError{Op: "rename", Err: syscall.EXDEV} }
	// Ein leeres Volume (vom Panel angelegt) ist erlaubt
	if err := os.MkdirAll(f.target.path, 0o750); err != nil {
		t.Fatal(err)
	}
	if _, err := f.mover.Start(context.Background(), testUUID, DirectionImport); err != nil {
		t.Fatal(err)
	}
	status := f.waitFor(t, StateImported)
	if *status.Method != MethodCopy {
		t.Fatalf("Methode %v", *status.Method)
	}
	assertTree(t, f.target.path, 1234, 1235)
	if _, err := os.Stat(filepath.Join(f.source, testUUID)); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("Original nicht gelöscht: %v", err)
	}
	if err := f.mover.Forget(testUUID); err != nil {
		t.Fatal(err)
	}
	if status := f.waitFor(t, StateNone); status.Direction != nil {
		t.Fatalf("Eintrag nicht vergessen: %+v", status)
	}
	if _, err := f.mover.Start(context.Background(), testUUID, DirectionRevert); !errors.Is(err, ErrInvalidState) {
		t.Fatalf("Rückweg nach dem Abschluss: %v", err)
	}
}

func TestPreconditions(t *testing.T) {
	f := newFixture(t)
	ctx := context.Background()

	f.containers.state = server.ContainerState{Exists: true, Running: true}
	if _, err := f.mover.Start(ctx, testUUID, DirectionImport); !errors.Is(err, ErrPelicanRunning) {
		t.Fatalf("laufender Pelican-Container: %v", err)
	}
	f.containers.state = server.ContainerState{}

	if err := os.MkdirAll(f.target.path, 0o750); err != nil {
		t.Fatal(err)
	}
	writeFile(t, filepath.Join(f.target.path, "world.dat"), "neu", 0o600)
	if _, err := f.mover.Start(ctx, testUUID, DirectionImport); !errors.Is(err, ErrTargetNotEmpty) {
		t.Fatalf("Ziel nicht leer: %v", err)
	}
	if err := os.RemoveAll(f.target.path); err != nil {
		t.Fatal(err)
	}

	if _, err := f.mover.Start(ctx, testUUID, DirectionRevert); !errors.Is(err, ErrInvalidState) {
		t.Fatalf("Rückweg ohne Import: %v", err)
	}
	if _, err := f.mover.Start(ctx, testUUID, "sideways"); !errors.Is(err, ErrInvalidState) {
		t.Fatalf("unbekannte Richtung: %v", err)
	}
	if _, err := f.mover.Start(ctx, "11111111-2222-4333-8444-555555555555", DirectionImport); !errors.Is(err, server.ErrNotFound) {
		t.Fatalf("unbekannter Server: %v", err)
	}

	f.target.block = server.ErrRunning
	if _, err := f.mover.Start(ctx, testUUID, DirectionImport); !errors.Is(err, server.ErrRunning) {
		t.Fatalf("laufender Server: %v", err)
	}
	f.target.block = nil
	if status, _ := f.mover.Status(ctx, testUUID); status.State != StateNone {
		t.Fatalf("abgelehnter Start hat Spuren hinterlassen: %+v", status)
	}

	if err := os.RemoveAll(filepath.Join(f.source, testUUID)); err != nil {
		t.Fatal(err)
	}
	if _, err := f.mover.Start(ctx, testUUID, DirectionImport); !errors.Is(err, ErrSourceMissing) {
		t.Fatalf("fehlende Quelle: %v", err)
	}
}

func TestInterruptedCopyIsCleanedAndRetried(t *testing.T) {
	f := newFixture(t)
	// Unterbrochener Lauf: Fortschritt "moving", halbe Kopie im Ziel
	if err := os.MkdirAll(f.target.path, 0o750); err != nil {
		t.Fatal(err)
	}
	writeFile(t, filepath.Join(f.target.path, "halb.dat"), "x", 0o600)
	if err := f.mover.save(testUUID, &record{State: StateMoving, Direction: DirectionImport, Phase: phaseMove, Method: MethodCopy, OwnerUID: 4321, OwnerGID: 4321}); err != nil {
		t.Fatal(err)
	}
	f.mover = f.newMover(t)
	f.mover.rename = func(string, string) error { return &os.LinkError{Op: "rename", Err: syscall.EXDEV} }
	status := f.waitFor(t, StateFailed)
	if status.Error == nil {
		t.Fatal("Fehlermeldung fehlt")
	}
	if _, err := os.Stat(f.target.path); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("halbe Kopie nicht gelöscht: %v", err)
	}
	if _, err := f.mover.Start(context.Background(), testUUID, DirectionImport); err != nil {
		t.Fatal(err)
	}
	f.waitFor(t, StateImported)
	assertTree(t, f.target.path, 1234, 1235)
}

func TestInterruptedRemovalIsResumed(t *testing.T) {
	f := newFixture(t)
	// Kopie fertig, Original erst halb gelöscht
	if err := os.MkdirAll(filepath.Dir(f.target.path), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := copyTree(filepath.Join(f.source, testUUID), f.target.path, func(int64) {}); err != nil {
		t.Fatal(err)
	}
	if err := os.Remove(filepath.Join(f.source, testUUID, "server.cfg")); err != nil {
		t.Fatal(err)
	}
	if err := f.mover.save(testUUID, &record{State: StateMoving, Direction: DirectionImport, Phase: phaseRemove, Method: MethodCopy, OwnerUID: 4321, OwnerGID: 4321}); err != nil {
		t.Fatal(err)
	}
	f.mover = f.newMover(t)
	f.waitFor(t, StateFailed)
	if _, err := os.Stat(filepath.Join(f.target.path, "server.cfg")); err != nil {
		t.Fatalf("fertige Kopie angetastet: %v", err)
	}
	if _, err := f.mover.Start(context.Background(), testUUID, DirectionImport); err != nil {
		t.Fatal(err)
	}
	f.waitFor(t, StateImported)
	assertTree(t, f.target.path, 1234, 1235)
	if _, err := os.Stat(filepath.Join(f.source, testUUID)); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("Rest des Originals nicht gelöscht: %v", err)
	}
}

func TestFailedRevertKeepsServerImported(t *testing.T) {
	f := newFixture(t)
	ctx := context.Background()
	if _, err := f.mover.Start(ctx, testUUID, DirectionImport); err != nil {
		t.Fatal(err)
	}
	f.waitFor(t, StateImported)
	f.mover.rename = func(string, string) error { return &os.LinkError{Op: "rename", Err: syscall.EACCES} }
	if _, err := f.mover.Start(ctx, testUUID, DirectionRevert); err != nil {
		t.Fatal(err)
	}
	status := f.waitFor(t, StateImported)
	if status.Error == nil {
		t.Fatal("Fehler des Rückwegs wird nicht angezeigt")
	}
	assertTree(t, f.target.path, 1234, 1235)
	f.mover.rename = os.Rename
	if _, err := f.mover.Start(ctx, testUUID, DirectionRevert); err != nil {
		t.Fatal(err)
	}
	f.waitFor(t, StateNone)
}
