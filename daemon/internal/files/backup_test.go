package files

import (
	"bytes"
	"context"
	"os"
	"path/filepath"
	"testing"
)

func TestBackupRoundTrip(t *testing.T) {
	// Die Denylist gilt im Backup nicht; ignore-Muster schon
	source, dir := newTestFS(t, &testQuota{}, "secret.cfg")
	writeFile(t, dir, "server.cfg", "hostname test")
	writeFile(t, dir, "secret.cfg", "rcon geheim")
	writeFile(t, dir, "maps/gm_construct.bsp", "map")
	writeFile(t, dir, "logs/latest.log", "log")
	writeFile(t, dir, "cache/a.tmp", "tmp")
	if err := os.Symlink("server.cfg", filepath.Join(dir, "link.cfg")); err != nil {
		t.Fatal(err)
	}

	var archive bytes.Buffer
	skipped, err := source.WriteBackup(context.Background(), &archive, []string{"*.log", "cache/"}, nil)
	if err != nil || skipped != 0 {
		t.Fatalf("WriteBackup: %v, übergangen %d", err, skipped)
	}

	target, targetDir := newTestFS(t, &testQuota{}, "secret.cfg")
	writeFile(t, targetDir, "server.cfg", "alt")
	writeFile(t, targetDir, "bleibt.txt", "x")
	result, err := target.RestoreBackup(context.Background(), bytes.NewReader(archive.Bytes()), false, nil)
	if err != nil {
		t.Fatal(err)
	}
	if got := readFile(t, targetDir, "server.cfg"); got != "hostname test" {
		t.Fatalf("server.cfg = %q", got)
	}
	if got := readFile(t, targetDir, "secret.cfg"); got != "rcon geheim" {
		t.Fatalf("Dateien der Denylist fehlen: %q", got)
	}
	if got := readFile(t, targetDir, "maps/gm_construct.bsp"); got != "map" {
		t.Fatalf("maps = %q", got)
	}
	if readFile(t, targetDir, "bleibt.txt") != "x" {
		t.Fatal("ohne truncate müssen andere Dateien bleiben")
	}
	for _, name := range []string{"logs/latest.log", "cache/a.tmp", "link.cfg"} {
		if _, err := os.Lstat(filepath.Join(targetDir, name)); !os.IsNotExist(err) {
			t.Fatalf("%s sollte fehlen: %v", name, err)
		}
	}
	// Symlink im Archiv wird beim Zurückspielen übergangen
	if result.Skipped != 1 {
		t.Fatalf("übergangen %d, erwartet 1", result.Skipped)
	}

	// truncate löscht vorher alles
	if _, err := target.RestoreBackup(context.Background(), bytes.NewReader(archive.Bytes()), true, nil); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(targetDir, "bleibt.txt")); !os.IsNotExist(err) {
		t.Fatalf("bleibt.txt sollte gelöscht sein: %v", err)
	}
}

func TestRestoreBackupRejectsGarbageAndRespectsQuota(t *testing.T) {
	target, _ := newTestFS(t, &testQuota{})
	_, err := target.RestoreBackup(context.Background(), bytes.NewReader([]byte("kein gzip")), false, nil)
	if err != ErrArchive {
		t.Fatalf("Fehler %v, erwartet ErrArchive", err)
	}

	source, dir := newTestFS(t, &testQuota{})
	writeFile(t, dir, "big.bin", string(bytes.Repeat([]byte("x"), 4096)))
	var archive bytes.Buffer
	if _, err := source.WriteBackup(context.Background(), &archive, nil, nil); err != nil {
		t.Fatal(err)
	}
	small, _ := newTestFS(t, &testQuota{limit: 1024})
	_, err = small.RestoreBackup(context.Background(), bytes.NewReader(archive.Bytes()), false, nil)
	expectError(t, err, ErrDiskFull)
}

func TestWriteBackupStopsOnCancel(t *testing.T) {
	source, dir := newTestFS(t, &testQuota{})
	writeFile(t, dir, "a.txt", "a")
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	var archive bytes.Buffer
	if _, err := source.WriteBackup(ctx, &archive, nil, nil); err == nil {
		t.Fatal("abgebrochenes Backup darf nicht gelingen")
	}
}
