package files

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// repoArchive baut ein tar.gz wie GitHub: alles liegt in einem Oberordner.
func repoArchive(t *testing.T, files map[string]string) *bytes.Buffer {
	t.Helper()
	var buffer bytes.Buffer
	gz := gzip.NewWriter(&buffer)
	archive := tar.NewWriter(gz)
	write := func(header *tar.Header, content string) {
		if err := archive.WriteHeader(header); err != nil {
			t.Fatal(err)
		}
		if _, err := archive.Write([]byte(content)); err != nil {
			t.Fatal(err)
		}
	}
	write(&tar.Header{Typeflag: tar.TypeXGlobalHeader, Name: "pax_global_header", PAXRecords: map[string]string{"comment": "abc"}}, "")
	write(&tar.Header{Typeflag: tar.TypeDir, Name: "owner-repo-abc123/", Mode: 0o755}, "")
	for name, content := range files {
		write(&tar.Header{Typeflag: tar.TypeReg, Name: "owner-repo-abc123/" + name, Mode: 0o644, Size: int64(len(content))}, content)
	}
	// Ein Symlink im Repo wird übergangen, nie angelegt
	write(&tar.Header{Typeflag: tar.TypeSymlink, Name: "owner-repo-abc123/link", Linkname: "/etc/passwd"}, "")
	if err := archive.Close(); err != nil {
		t.Fatal(err)
	}
	if err := gz.Close(); err != nil {
		t.Fatal(err)
	}
	return &buffer
}

func readTree(t *testing.T, dir string) map[string]string {
	t.Helper()
	result := map[string]string{}
	err := filepath.WalkDir(dir, func(current string, entry os.DirEntry, err error) error {
		if err != nil || entry.IsDir() {
			return err
		}
		data, readErr := os.ReadFile(current)
		if readErr != nil {
			return readErr
		}
		relative, _ := filepath.Rel(dir, current)
		result[filepath.ToSlash(relative)] = string(data)
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	return result
}

func TestExtractTarGzStripsAndReplaces(t *testing.T) {
	f, dir := newTestFS(t, nil, "*.secret")
	writeFile(t, dir, "addons/mod/old.lua", "alt")
	writeFile(t, dir, "addons/mod/lua/keep.lua", "vorher")
	writeFile(t, dir, "addons/mod/data/token.secret", "geheim")
	writeFile(t, dir, "addons/other.txt", "daneben")

	archive := repoArchive(t, map[string]string{
		"addon.json":      "{}",
		"lua/keep.lua":    "nachher",
		"lua/new/x.lua":   "neu",
		"config.secret":   "aus dem Repo",
		"../escape.txt":   "nie",
		"deep/../ok.txt":  "nie",
		"empty/.gitkeep":  "",
		"materials/a.vmt": "m",
	})
	result, err := f.ExtractTarGz(context.Background(), archive, "/addons/mod", 1, "", true)
	if err != nil {
		t.Fatal(err)
	}
	got := readTree(t, filepath.Join(dir, "addons"))
	want := map[string]string{
		"mod/addon.json":        "{}",
		"mod/lua/keep.lua":      "nachher",
		"mod/lua/new/x.lua":     "neu",
		"mod/empty/.gitkeep":    "",
		"mod/materials/a.vmt":   "m",
		"mod/data/token.secret": "geheim", // gesperrt: bleibt, wird nicht überschrieben
		"other.txt":             "daneben",
	}
	if len(got) != len(want) {
		t.Fatalf("Inhalt %v, erwartet %v", got, want)
	}
	for name, content := range want {
		if got[name] != content {
			t.Errorf("%s = %q, erwartet %q", name, got[name], content)
		}
	}
	if result.Skipped < 3 {
		t.Errorf("übergangen: %d, erwartet mindestens Symlink, .. und gesperrte Datei", result.Skipped)
	}
	if _, err := os.Lstat(filepath.Join(dir, "addons/mod/link")); !errors.Is(err, os.ErrNotExist) {
		t.Errorf("Symlink angelegt: %v", err)
	}
	if _, err := os.Stat(filepath.Join(dir, "escape.txt")); !errors.Is(err, os.ErrNotExist) {
		t.Error("Pfad außerhalb des Ziels geschrieben")
	}
}

func TestExtractTarGzOverlayKeepsOtherFiles(t *testing.T) {
	f, dir := newTestFS(t, nil)
	writeFile(t, dir, "garrysmod/data/save.txt", "spielstand")
	if _, err := f.ExtractTarGz(context.Background(), repoArchive(t, map[string]string{"lua/a.lua": "a"}), "garrysmod", 1, "", false); err != nil {
		t.Fatal(err)
	}
	got := readTree(t, filepath.Join(dir, "garrysmod"))
	if got["data/save.txt"] != "spielstand" || got["lua/a.lua"] != "a" {
		t.Errorf("Inhalt %v", got)
	}
}

func TestExtractTarGzRejectsRootAndRespectsQuota(t *testing.T) {
	f, _ := newTestFS(t, nil)
	if _, err := f.ExtractTarGz(context.Background(), repoArchive(t, nil), "/", 1, "", true); !errors.Is(err, ErrRootChange) {
		t.Errorf("Wurzel: %v", err)
	}
	limited, _ := newTestFS(t, &testQuota{limit: 10})
	big := repoArchive(t, map[string]string{"big.bin": string(bytes.Repeat([]byte("x"), 100))})
	if _, err := limited.ExtractTarGz(context.Background(), big, "repo", 1, "", true); !errors.Is(err, ErrDiskFull) {
		t.Errorf("Quota: %v", err)
	}
	if _, err := f.ExtractTarGz(context.Background(), bytes.NewBufferString("kein gzip"), "repo", 1, "", true); !errors.Is(err, ErrArchive) {
		t.Errorf("kein Archiv: %v", err)
	}
}

func TestExtractTarGzTakesOnlySubdir(t *testing.T) {
	f, dir := newTestFS(t, nil)
	writeFile(t, dir, "garrysmod/cfg/server.cfg", "eigene Konfiguration")
	archive := repoArchive(t, map[string]string{
		"README.md":    "nicht übernehmen",
		"docs/plan.md": "nicht übernehmen",
		"gmod-server-files/addons/a/lua/init.lua":  "addon",
		"gmod-server-files/gamemodes/gm/gm.txt":    "gamemode",
		"gmod-server-files-alt/addons/x/x.lua":     "ähnlicher Name, nicht übernehmen",
		"gmod-server-files/../escape.txt":          "nie",
		"gmod-server-files/gamemodes/gm/../ok.txt": "nie",
	})
	if _, err := f.ExtractTarGz(context.Background(), archive, "/garrysmod", 1, "/gmod-server-files/", false); err != nil {
		t.Fatal(err)
	}
	got := readTree(t, filepath.Join(dir, "garrysmod"))
	want := map[string]string{
		"cfg/server.cfg":        "eigene Konfiguration",
		"addons/a/lua/init.lua": "addon",
		"gamemodes/gm/gm.txt":   "gamemode",
	}
	if len(got) != len(want) {
		t.Fatalf("Inhalt %v, erwartet %v", got, want)
	}
	for name, content := range want {
		if got[name] != content {
			t.Errorf("%s = %q, erwartet %q", name, got[name], content)
		}
	}
	if _, err := os.Stat(filepath.Join(dir, "escape.txt")); !errors.Is(err, os.ErrNotExist) {
		t.Error("Pfad außerhalb des Ziels geschrieben")
	}
}

func TestExtractTarGzMissingSubdirKeepsTarget(t *testing.T) {
	f, dir := newTestFS(t, nil)
	writeFile(t, dir, "garrysmod/cfg/server.cfg", "eigene Konfiguration")
	archive := repoArchive(t, map[string]string{"anderer-ordner/a.lua": "a"})
	// Auch mit "Spiegeln" darf ein fehlender Ordner den Zielordner nicht leeren.
	_, err := f.ExtractTarGz(context.Background(), archive, "garrysmod", 1, "gmod-server-files", true)
	if err == nil || !strings.Contains(err.Error(), "gmod-server-files") {
		t.Fatalf("Fehler erwartet: %v", err)
	}
	if got := readTree(t, filepath.Join(dir, "garrysmod")); got["cfg/server.cfg"] != "eigene Konfiguration" || len(got) != 1 {
		t.Errorf("Ziel verändert: %v", got)
	}
}
