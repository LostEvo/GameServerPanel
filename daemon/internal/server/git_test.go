package server_test

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/lostevo/gameserverpanel/daemon/internal/gitsync"
	"github.com/lostevo/gameserverpanel/daemon/internal/server"
)

// fakeGit liefert je Repository einen festen Commit und ein Archiv mit GitHubs Präfix-Ordner.
type fakeGit struct {
	mu         sync.Mutex
	sha        string
	files      map[string]string
	resolveErr error
	downloads  int
	// slow verzögert jedes gelesene Stück des Archivs (für Fortschrittszeilen)
	slow time.Duration
}

// slowBody liefert das Archiv in kleinen Stücken mit Pause und nennt die Größe wie gitsync.Sized.
type slowBody struct {
	data  []byte
	size  int64
	delay time.Duration
}

func (b *slowBody) Read(p []byte) (int, error) {
	if len(b.data) == 0 {
		return 0, io.EOF
	}
	time.Sleep(b.delay)
	n := copy(p[:min(len(p), 64)], b.data)
	b.data = b.data[n:]
	return n, nil
}

func (b *slowBody) Close() error { return nil }
func (b *slowBody) Size() int64  { return b.size }

func (g *fakeGit) Resolve(_ context.Context, _ gitsync.Repo) (string, error) {
	g.mu.Lock()
	defer g.mu.Unlock()
	return g.sha, g.resolveErr
}

func (g *fakeGit) Download(_ context.Context, _ gitsync.Repo, sha string) (io.ReadCloser, error) {
	g.mu.Lock()
	defer g.mu.Unlock()
	g.downloads++
	var buf bytes.Buffer
	gz := gzip.NewWriter(&buf)
	tw := tar.NewWriter(gz)
	prefix := "owner-repo-" + sha[:7] + "/"
	if err := tw.WriteHeader(&tar.Header{Name: prefix, Typeflag: tar.TypeDir, Mode: 0o755}); err != nil {
		return nil, err
	}
	for name, content := range g.files {
		if err := tw.WriteHeader(&tar.Header{Name: prefix + name, Typeflag: tar.TypeReg, Mode: 0o644, Size: int64(len(content))}); err != nil {
			return nil, err
		}
		if _, err := tw.Write([]byte(content)); err != nil {
			return nil, err
		}
	}
	if err := tw.Close(); err != nil {
		return nil, err
	}
	if err := gz.Close(); err != nil {
		return nil, err
	}
	if g.slow > 0 {
		return &slowBody{data: buf.Bytes(), size: int64(buf.Len()), delay: g.slow}, nil
	}
	return io.NopCloser(&buf), nil
}

func (g *fakeGit) set(sha string, files map[string]string, err error) {
	g.mu.Lock()
	defer g.mu.Unlock()
	g.sha, g.files, g.resolveErr = sha, files, err
}

func (g *fakeGit) count() int {
	g.mu.Lock()
	defer g.mu.Unlock()
	return g.downloads
}

func TestGitSyncBeforeStart(t *testing.T) {
	f := newFixture(t)
	git := &fakeGit{}
	f.env.Git = git
	f.env.GitStateDir = filepath.Join(f.dir, "git")
	git.set("1111111111111111111111111111111111111111", map[string]string{"lua/init.lua": "print(1)", "README.md": "hallo"}, nil)

	cfg := testConfig()
	cfg.Git = []gitsync.Repo{{ID: "repo1", Repository: "owner/repo", Path: "garrysmod/addons/mein-addon", Clean: true}}
	instance := f.put(t, cfg)
	addon := filepath.Join(instance.VolumePath(), "garrysmod/addons/mein-addon")
	if err := os.MkdirAll(addon, 0o750); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(addon, "alt.lua"), []byte("weg"), 0o644); err != nil {
		t.Fatal(err)
	}

	start := func() []server.GitResult {
		t.Helper()
		if err := instance.Start(); err != nil {
			t.Fatal(err)
		}
		waitState(t, instance, server.StateRunning)
		results := <-f.reporter.Git
		if err := instance.Stop(); err != nil {
			t.Fatal(err)
		}
		waitState(t, instance, server.StateOffline)
		return results
	}

	results := start()
	if len(results) != 1 || !results[0].Changed || results[0].Commit != git.sha || results[0].Error != "" {
		t.Fatalf("Ergebnis: %+v", results)
	}
	if data, err := os.ReadFile(filepath.Join(addon, "lua/init.lua")); err != nil || string(data) != "print(1)" {
		t.Errorf("Datei aus dem Repo: %q %v", data, err)
	}
	if _, err := os.Stat(filepath.Join(addon, "alt.lua")); !errors.Is(err, os.ErrNotExist) {
		t.Errorf("Spiegeln hat alte Datei behalten: %v", err)
	}
	if !consoleContains(instance, "auf 1111111 aktualisiert") {
		t.Error("Konsolenzeile fehlt")
	}

	// Gleicher Commit: kein erneuter Download
	results = start()
	if git.count() != 1 || results[0].Changed || results[0].Commit != git.sha {
		t.Errorf("unverändert: downloads=%d %+v", git.count(), results)
	}

	// Fehler: Server startet trotzdem, alter Commit bleibt gemeldet
	git.set("2222222222222222222222222222222222222222", nil, gitsync.ErrNoAccess)
	results = start()
	if results[0].Error == "" || results[0].Commit != "1111111111111111111111111111111111111111" {
		t.Errorf("Fehler: %+v", results)
	}
	if _, err := os.Stat(filepath.Join(addon, "lua/init.lua")); err != nil {
		t.Errorf("alter Stand fehlt: %v", err)
	}

	// Neuer Commit: neu holen
	git.set("3333333333333333333333333333333333333333", map[string]string{"neu.lua": "x"}, nil)
	results = start()
	if !results[0].Changed || git.count() != 2 {
		t.Errorf("neuer Commit: %+v", results)
	}
	if _, err := os.Stat(filepath.Join(addon, "lua/init.lua")); !errors.Is(err, os.ErrNotExist) {
		t.Errorf("Spiegeln: alte Repo-Datei noch da: %v", err)
	}

	if err := f.manager.Delete(context.Background(), testUUID); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(f.dir, "git", testUUID+".json")); !errors.Is(err, os.ErrNotExist) {
		t.Errorf("Stand nach Löschen noch da: %v", err)
	}
}

func TestGitSyncTakesSourceFolder(t *testing.T) {
	f := newFixture(t)
	git := &fakeGit{}
	f.env.Git = git
	f.env.GitStateDir = filepath.Join(f.dir, "git")
	git.set("4444444444444444444444444444444444444444", map[string]string{
		"README.md": "nicht kopieren",
		"gmod-server-files/addons/a/lua/init.lua": "print(1)",
		"gmod-server-files/gamemodes/gm/gm.txt":   "gm",
	}, nil)

	cfg := testConfig()
	cfg.Git = []gitsync.Repo{{ID: "repo1", Repository: "owner/repo", Source: "gmod-server-files", Path: "garrysmod"}}
	instance := f.put(t, cfg)
	root := filepath.Join(instance.VolumePath(), "garrysmod")
	if err := os.MkdirAll(filepath.Join(root, "cfg"), 0o750); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(root, "cfg/server.cfg"), []byte("bleibt"), 0o644); err != nil {
		t.Fatal(err)
	}

	if err := instance.Start(); err != nil {
		t.Fatal(err)
	}
	waitState(t, instance, server.StateRunning)
	results := <-f.reporter.Git
	if err := instance.Stop(); err != nil {
		t.Fatal(err)
	}
	waitState(t, instance, server.StateOffline)

	if len(results) != 1 || !results[0].Changed || results[0].Error != "" {
		t.Fatalf("Ergebnis: %+v", results)
	}
	for name, want := range map[string]string{"addons/a/lua/init.lua": "print(1)", "gamemodes/gm/gm.txt": "gm", "cfg/server.cfg": "bleibt"} {
		if data, err := os.ReadFile(filepath.Join(root, name)); err != nil || string(data) != want {
			t.Errorf("%s: %q %v", name, data, err)
		}
	}
	for _, name := range []string{"README.md", "gmod-server-files"} {
		if _, err := os.Stat(filepath.Join(root, name)); !errors.Is(err, os.ErrNotExist) {
			t.Errorf("%s sollte fehlen: %v", name, err)
		}
	}
}

func TestParseConfigValidatesGit(t *testing.T) {
	cfg := testConfig()
	cfg.Git = []gitsync.Repo{{ID: "a", Repository: "owner/repo", Path: "/"}}
	if err := cfg.Validate(); err == nil {
		t.Error("Wurzel als Ziel akzeptiert")
	}
	cfg.Git = []gitsync.Repo{{ID: "a", Repository: "owner/repo", Path: "x"}, {ID: "a", Repository: "owner/repo", Path: "y"}}
	if err := cfg.Validate(); err == nil {
		t.Error("doppelte ID akzeptiert")
	}
}

func TestGitSyncShowsProgress(t *testing.T) {
	defer server.SetGitProgressInterval(20 * time.Millisecond)()
	f := newFixture(t)
	git := &fakeGit{slow: 5 * time.Millisecond}
	f.env.Git = git
	f.env.GitStateDir = filepath.Join(f.dir, "git")
	files := map[string]string{}
	for i := range 40 {
		// Zufällige Inhalte komprimieren schlecht, so wird das Archiv einige KB groß
		files[fmt.Sprintf("lua/datei%02d.lua", i)] = strings.Repeat(fmt.Sprintf("%x", i*7919), 200)
	}
	git.set("3333333333333333333333333333333333333333", files, nil)

	cfg := testConfig()
	cfg.Git = []gitsync.Repo{{ID: "repo1", Repository: "owner/repo", Path: "garrysmod/addons/gross"}}
	instance := f.put(t, cfg)
	if err := instance.Start(); err != nil {
		t.Fatal(err)
	}
	waitState(t, instance, server.StateRunning)
	<-f.reporter.Git
	if err := instance.Stop(); err != nil {
		t.Fatal(err)
	}
	waitState(t, instance, server.StateOffline)

	var progress []string
	for _, line := range instance.Console(500) {
		if strings.Contains(line, "GitHub owner/repo:") && strings.Contains(line, "%)") {
			progress = append(progress, line)
		}
	}
	if len(progress) == 0 {
		t.Fatalf("keine Fortschrittszeile in der Konsole: %q", instance.Console(500))
	}
	if !strings.Contains(progress[0], " KB von ") || !strings.Contains(progress[0], "Dateien") {
		t.Errorf("Fortschrittszeile: %q", progress[0])
	}
	if !consoleContains(instance, "auf 3333333 aktualisiert (") || !consoleContains(instance, "40 Dateien)") {
		t.Errorf("Abschlusszeile fehlt: %q", instance.Console(500))
	}
}
