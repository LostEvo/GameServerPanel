package files

import (
	"archive/tar"
	"archive/zip"
	"bytes"
	"compress/gzip"
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

type testQuota struct {
	mu    sync.Mutex
	limit int64
	used  int64
}

func (q *testQuota) Available() int64 {
	q.mu.Lock()
	defer q.mu.Unlock()
	if q.limit <= 0 {
		return -1
	}
	return max(q.limit-q.used, 0)
}

func (q *testQuota) Adjust(delta int64) {
	q.mu.Lock()
	defer q.mu.Unlock()
	q.used = max(q.used+delta, 0)
}

func newTestFS(t *testing.T, quota Quota, denylist ...string) (*Filesystem, string) {
	t.Helper()
	dir := filepath.Join(t.TempDir(), "volume")
	if err := os.MkdirAll(dir, 0o750); err != nil {
		t.Fatal(err)
	}
	f := New(Options{Root: dir, UID: os.Getuid(), GID: os.Getgid(), Quota: quota, Denylist: denylist,
		Pull: PullOptions{AllowPrivate: true}})
	t.Cleanup(f.Close)
	return f, dir
}

func writeFile(t *testing.T, dir, name, content string) {
	t.Helper()
	full := filepath.Join(dir, filepath.FromSlash(name))
	if err := os.MkdirAll(filepath.Dir(full), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(full, []byte(content), 0o644); err != nil {
		t.Fatal(err)
	}
}

func readFile(t *testing.T, dir, name string) string {
	t.Helper()
	data, err := os.ReadFile(filepath.Join(dir, filepath.FromSlash(name)))
	if err != nil {
		t.Fatal(err)
	}
	return string(data)
}

func expectError(t *testing.T, err error, want *Error) {
	t.Helper()
	var got *Error
	if !errors.As(err, &got) || got.Code != want.Code {
		t.Fatalf("Fehler %v, erwartet %s", err, want.Code)
	}
}

func TestClean(t *testing.T) {
	cases := map[string]string{
		"":                 ".",
		"/":                ".",
		"/config":          "config",
		"config/":          "config",
		"a/./b//c":         "a/b/c",
		"../../etc/shadow": "etc/shadow",
		"/a/../../b":       "b",
		`a\b`:              "a/b",
	}
	for input, want := range cases {
		got, err := Clean(input)
		if err != nil || got != want {
			t.Errorf("Clean(%q) = %q, %v; erwartet %q", input, got, err, want)
		}
	}
	for _, bad := range []string{"a\x00b", string([]byte{0xff, 0xfe}), strings.Repeat("a", 256), strings.Repeat("a/", 2100)} {
		if _, err := Clean(bad); err == nil {
			t.Errorf("Clean(%q) sollte scheitern", bad)
		}
	}
	if Display(".") != "/" || Display("a/b") != "/a/b" {
		t.Fatal("Display falsch")
	}
}

func TestDenylist(t *testing.T) {
	list := NewDenylist([]string{"*.jar", "/config/secret.cfg", "private/", "logs/*.log", "!logs/keep.log", "  ", "[bad"})
	cases := map[string]bool{
		"server.jar":          true,
		"plugins/x.jar":       true,
		"x.jar/inner.txt":     true,
		"config/secret.cfg":   true,
		"other/secret.cfg":    false,
		"private":             true,
		"private/a/b.txt":     true,
		"sub/private/a":       true,
		"logs/latest.log":     true,
		"logs/keep.log":       false,
		"logs/sub/latest.log": false,
		"server.properties":   false,
		".":                   false,
	}
	for input, want := range cases {
		if got := list.Denied(input); got != want {
			t.Errorf("Denied(%q) = %v, erwartet %v", input, got, want)
		}
	}
	if !NewDenylist(nil).Empty() || NewDenylist(nil).Denied("a") {
		t.Fatal("leere Liste sperrt")
	}
}

func TestListSortsAndMarks(t *testing.T) {
	f, dir := newTestFS(t, nil, "*.jar")
	writeFile(t, dir, "b.txt", "bb")
	writeFile(t, dir, "A.txt", "a")
	writeFile(t, dir, "server.jar", "jar")
	writeFile(t, dir, "zdir/inner.txt", "x")
	if err := os.Symlink("/etc", filepath.Join(dir, "escape")); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink("zdir", filepath.Join(dir, "inside")); err != nil {
		t.Fatal(err)
	}
	listing, err := f.List("/")
	if err != nil {
		t.Fatal(err)
	}
	var names []string
	byName := map[string]Entry{}
	for _, entry := range listing.Entries {
		names = append(names, entry.Name)
		byName[entry.Name] = entry
	}
	if got := strings.Join(names, ","); got != "inside,zdir,A.txt,b.txt,escape,server.jar" {
		t.Fatalf("Reihenfolge %s", got)
	}
	if !byName["server.jar"].Denied || byName["b.txt"].Size != 2 || byName["b.txt"].Permissions != "644" {
		t.Fatalf("Einträge %+v", byName)
	}
	if e := byName["escape"]; !e.Symlink || e.Type != "other" {
		t.Fatalf("Symlink nach außen: %+v", e)
	}
	if e := byName["inside"]; !e.Symlink || e.Type != "directory" {
		t.Fatalf("Symlink nach innen: %+v", e)
	}
	if listing.Path != "/" {
		t.Fatalf("Pfad %q", listing.Path)
	}
	_, err = f.List("/b.txt")
	expectError(t, err, ErrNotDirectory)
	_, err = f.List("/fehlt")
	expectError(t, err, ErrNotFound)
	_, err = f.List("/escape")
	expectError(t, err, ErrInvalidPath)
}

func TestSymlinkEscapeIsRejected(t *testing.T) {
	f, dir := newTestFS(t, nil)
	outside := t.TempDir()
	writeFile(t, outside, "secret.txt", "geheim")
	if err := os.Symlink(outside, filepath.Join(dir, "link")); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(filepath.Join(outside, "secret.txt"), filepath.Join(dir, "file-link")); err != nil {
		t.Fatal(err)
	}
	if _, _, err := f.ReadContent("/link/secret.txt"); err == nil {
		t.Fatal("Lesen über Symlink nach außen möglich")
	}
	if _, _, err := f.ReadContent("/file-link"); err == nil {
		t.Fatal("Datei-Symlink nach außen lesbar")
	}
	if _, err := f.Write("/link/new.txt", strings.NewReader("x"), 1); err == nil {
		t.Fatal("Schreiben über Symlink nach außen möglich")
	}
	if err := f.CreateDirectory("/link/sub"); err == nil {
		t.Fatal("Ordner über Symlink nach außen angelegt")
	}
	if err := f.Delete("/link/secret.txt"); err == nil {
		t.Fatal("Löschen über Symlink nach außen möglich")
	}
	if err := f.Delete("/link"); err != nil {
		t.Fatalf("Symlink selbst löschen: %v", err)
	}
	if readFile(t, outside, "secret.txt") != "geheim" {
		t.Fatal("Datei außerhalb verändert")
	}
	if _, err := f.Write("/../../escape.txt", strings.NewReader("x"), 1); err != nil {
		t.Fatal(err)
	}
	if readFile(t, dir, "escape.txt") != "x" {
		t.Fatal(".. führt nicht ins Volume")
	}
}

func TestWriteAndReadContent(t *testing.T) {
	quota := &testQuota{limit: 100}
	f, dir := newTestFS(t, quota, "secret.cfg")
	entry, err := f.Write("/cfg/server.cfg", strings.NewReader("hostname x\n"), -1)
	if err != nil {
		t.Fatal(err)
	}
	if entry.Size != 11 || entry.Permissions != "644" || quota.used != 11 {
		t.Fatalf("Eintrag %+v, belegt %d", entry, quota.used)
	}
	if err := os.Chmod(filepath.Join(dir, "cfg/server.cfg"), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := f.Write("/cfg/server.cfg", strings.NewReader("hostname y\nmax 10\n"), -1); err != nil {
		t.Fatal(err)
	}
	data, read, err := f.ReadContent("/cfg/server.cfg")
	if err != nil || string(data) != "hostname y\nmax 10\n" || read.Permissions != "600" || quota.used != 18 {
		t.Fatalf("gelesen %q %+v %v, belegt %d", data, read, err, quota.used)
	}
	matches, _ := filepath.Glob(filepath.Join(dir, "cfg", ".gsp-*"))
	if len(matches) != 0 {
		t.Fatalf("temporäre Dateien übrig: %v", matches)
	}
	_, err = f.Write("/big.bin", bytes.NewReader(make([]byte, 90)), 90)
	expectError(t, err, ErrDiskFull)
	_, err = f.Write("/big.bin", bytes.NewReader(make([]byte, 90)), -1)
	expectError(t, err, ErrDiskFull)
	if _, err := os.Stat(filepath.Join(dir, "big.bin")); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("abgelehnte Datei existiert")
	}
	_, err = f.Write("/secret.cfg", strings.NewReader("x"), 1)
	expectError(t, err, ErrDenied)
	_, err = f.Write("/cfg", strings.NewReader("x"), 1)
	expectError(t, err, ErrIsDirectory)

	writeFile(t, dir, "bin.dat", "a\x00b")
	_, _, err = f.ReadContent("/bin.dat")
	expectError(t, err, ErrBinary)
	if err := os.WriteFile(filepath.Join(dir, "huge.txt"), bytes.Repeat([]byte("a"), EditorMaxBytes+1), 0o644); err != nil {
		t.Fatal(err)
	}
	_, _, err = f.ReadContent("/huge.txt")
	expectError(t, err, ErrTooLarge)
	_, _, err = f.ReadContent("/")
	expectError(t, err, ErrIsDirectory)
}

func TestIsBinary(t *testing.T) {
	if IsBinary([]byte("Grüße\n")) || !IsBinary([]byte{0, 1}) || !IsBinary([]byte{0xff, 0xfe, 0x41}) {
		t.Fatal("Erkennung falsch")
	}
	text := append(bytes.Repeat([]byte("a"), binarySniffBytes-1), []byte("ü")...)
	if IsBinary(text) {
		t.Fatal("abgeschnittenes Zeichen gilt als binär")
	}
}

func TestRenameCopyDeleteChmod(t *testing.T) {
	quota := &testQuota{}
	f, dir := newTestFS(t, quota, "/data/locked.txt")
	writeFile(t, dir, "a.txt", "aaa")
	writeFile(t, dir, "folder/x.txt", "xx")
	writeFile(t, dir, "folder/sub/y.txt", "y")
	writeFile(t, dir, "data/locked.txt", "l")

	if err := f.Rename("/a.txt", "/moved/b.txt"); err != nil {
		t.Fatal(err)
	}
	if readFile(t, dir, "moved/b.txt") != "aaa" {
		t.Fatal("verschieben fehlgeschlagen")
	}
	expectError(t, f.Rename("/moved/b.txt", "/folder/x.txt"), ErrExists)
	expectError(t, f.Rename("/folder", "/folder/sub/inner"), ErrIntoItself)
	expectError(t, f.Rename("/", "/x"), ErrRootChange)
	expectError(t, f.Rename("/data", "/free"), ErrDenied)
	expectError(t, f.Rename("/moved/b.txt", "/data/locked.txt"), ErrDenied)
	expectError(t, f.Rename("/fehlt", "/x"), ErrNotFound)

	if err := f.Copy(context.Background(), "/folder", "/copy"); err != nil {
		t.Fatal(err)
	}
	if readFile(t, dir, "copy/sub/y.txt") != "y" || readFile(t, dir, "folder/x.txt") != "xx" {
		t.Fatal("Kopie unvollständig")
	}
	if quota.used != 3 {
		t.Fatalf("Kopie belegt %d", quota.used)
	}
	expectError(t, f.Copy(context.Background(), "/folder", "/folder/sub/copy"), ErrIntoItself)
	expectError(t, f.Copy(context.Background(), "/folder", "/copy"), ErrExists)
	expectError(t, f.Copy(context.Background(), "/data", "/data2"), ErrDenied)
	quota.limit = quota.used + 1
	expectError(t, f.Copy(context.Background(), "/folder", "/copy2"), ErrDiskFull)
	if _, err := os.Stat(filepath.Join(dir, "copy2")); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("halbe Kopie übrig")
	}
	quota.limit = 0

	mode, err := ParseMode("750")
	if err != nil {
		t.Fatal(err)
	}
	if err := f.Chmod("/folder", mode); err != nil {
		t.Fatal(err)
	}
	if info, _ := os.Stat(filepath.Join(dir, "folder")); info.Mode().Perm() != 0o750 {
		t.Fatalf("Rechte %v", info.Mode().Perm())
	}
	for _, bad := range []string{"", "8", "1777", "-1", "77777", "abc"} {
		if _, err := ParseMode(bad); err == nil {
			t.Errorf("ParseMode(%q) sollte scheitern", bad)
		}
	}
	expectError(t, f.Chmod("/", 0o755), ErrRootChange)

	if err := f.CreateDirectory("/new/deep"); err != nil {
		t.Fatal(err)
	}
	expectError(t, f.CreateDirectory("/new/deep"), ErrExists)
	expectError(t, f.CreateDirectory("/moved/b.txt/x"), ErrNotDirectory)

	before := quota.used
	if err := f.Delete("/copy"); err != nil {
		t.Fatal(err)
	}
	if quota.used != before-3 {
		t.Fatalf("Löschen gibt %d frei", before-quota.used)
	}
	expectError(t, f.Delete("/"), ErrRootChange)
	expectError(t, f.Delete("/data"), ErrDenied)
	expectError(t, f.Delete("/fehlt"), ErrNotFound)
}

func TestCompressAndDecompress(t *testing.T) {
	for _, format := range []string{FormatZip, FormatTarGz} {
		t.Run(format, func(t *testing.T) {
			quota := &testQuota{}
			f, dir := newTestFS(t, quota)
			writeFile(t, dir, "world/level.dat", "level")
			writeFile(t, dir, "world/region/r.0.0.mca", strings.Repeat("r", 5000))
			writeFile(t, dir, "server.properties", "motd=x")
			if err := os.Chmod(filepath.Join(dir, "server.properties"), 0o755); err != nil {
				t.Fatal(err)
			}
			if err := os.Symlink("server.properties", filepath.Join(dir, "world/link")); err != nil {
				t.Fatal(err)
			}
			result, err := f.Compress(context.Background(), "/", []string{"world", "server.properties"}, format, nil)
			if err != nil {
				t.Fatal(err)
			}
			if !strings.HasPrefix(result.Path, "/archive-") || !strings.HasSuffix(result.Path, "."+format) {
				t.Fatalf("Archiv %q", result.Path)
			}
			if format == FormatZip && result.Skipped != 1 {
				t.Fatalf("zip übergeht Symlink nicht: %d", result.Skipped)
			}
			extracted, err := f.Decompress(context.Background(), result.Path, "/restore", nil)
			if err != nil {
				t.Fatal(err)
			}
			if extracted.Path != "/restore" {
				t.Fatalf("Ziel %q", extracted.Path)
			}
			if readFile(t, dir, "restore/world/region/r.0.0.mca") != strings.Repeat("r", 5000) ||
				readFile(t, dir, "restore/server.properties") != "motd=x" {
				t.Fatal("Inhalt nach dem Entpacken falsch")
			}
			if info, _ := os.Stat(filepath.Join(dir, "restore/server.properties")); info.Mode().Perm() != 0o755 {
				t.Fatalf("Rechte nach dem Entpacken %v", info.Mode().Perm())
			}
			if _, err := os.Lstat(filepath.Join(dir, "restore/world/link")); !errors.Is(err, os.ErrNotExist) {
				t.Fatal("Symlink aus dem Archiv angelegt")
			}
			second, err := f.Compress(context.Background(), "/", []string{"server.properties"}, format, nil)
			if err != nil || second.Path == result.Path {
				t.Fatalf("zweites Archiv %q %v", second.Path, err)
			}
		})
	}
}

func tarArchive(t *testing.T, entries []tar.Header, content map[string]string) []byte {
	t.Helper()
	var buf bytes.Buffer
	gz := gzip.NewWriter(&buf)
	writer := tar.NewWriter(gz)
	for _, header := range entries {
		body := content[header.Name]
		header.Size = int64(len(body))
		if header.Typeflag != tar.TypeReg {
			header.Size = 0
		}
		if header.Mode == 0 {
			header.Mode = 0o644
		}
		if err := writer.WriteHeader(&header); err != nil {
			t.Fatal(err)
		}
		if header.Typeflag == tar.TypeReg {
			if _, err := writer.Write([]byte(body)); err != nil {
				t.Fatal(err)
			}
		}
	}
	if err := writer.Close(); err != nil {
		t.Fatal(err)
	}
	if err := gz.Close(); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

func TestDecompressRejectsMaliciousEntries(t *testing.T) {
	f, dir := newTestFS(t, nil, "*.jar")
	outside := filepath.Dir(dir)
	if err := os.Symlink(outside, filepath.Join(dir, "trap")); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Join(dir, "out"), 0o755); err != nil {
		t.Fatal(err)
	}
	writeFile(t, outside, "victim.txt", "original")
	if err := os.Symlink(filepath.Join(outside, "victim.txt"), filepath.Join(dir, "out", "victim-link")); err != nil {
		t.Fatal(err)
	}
	archive := tarArchive(t, []tar.Header{
		{Name: "../evil.txt", Typeflag: tar.TypeReg},
		{Name: "/abs.txt", Typeflag: tar.TypeReg},
		{Name: "ok/../../evil2.txt", Typeflag: tar.TypeReg},
		{Name: "link", Typeflag: tar.TypeSymlink, Linkname: "/etc/passwd"},
		{Name: "hard", Typeflag: tar.TypeLink, Linkname: "/etc/passwd"},
		{Name: "dev", Typeflag: tar.TypeChar},
		{Name: "plugin.jar", Typeflag: tar.TypeReg},
		{Name: "victim-link", Typeflag: tar.TypeReg},
		{Name: "../trap/escaped.txt", Typeflag: tar.TypeReg},
		{Name: "good/file.txt", Typeflag: tar.TypeReg, Mode: 0o4777},
	}, map[string]string{
		"../evil.txt": "x", "/abs.txt": "x", "ok/../../evil2.txt": "x", "plugin.jar": "x",
		"victim-link": "überschrieben", "../trap/escaped.txt": "x", "good/file.txt": "gut",
	})
	if err := os.WriteFile(filepath.Join(dir, "evil.tar.gz"), archive, 0o644); err != nil {
		t.Fatal(err)
	}
	result, err := f.Decompress(context.Background(), "/evil.tar.gz", "/out", nil)
	if err != nil {
		t.Fatal(err)
	}
	if result.Skipped != 9 {
		t.Fatalf("übergangen %d, erwartet 9", result.Skipped)
	}
	if readFile(t, dir, "out/good/file.txt") != "gut" {
		t.Fatal("gültiger Eintrag fehlt")
	}
	if info, _ := os.Stat(filepath.Join(dir, "out/good/file.txt")); info.Mode().Perm() != 0o755 || info.Mode()&os.ModeSetuid != 0 {
		t.Fatalf("Rechte %v", info.Mode())
	}
	if readFile(t, outside, "victim.txt") != "original" {
		t.Fatal("Datei außerhalb über Symlink überschrieben")
	}
	for _, name := range []string{"evil.txt", "evil2.txt", "abs.txt", "escaped.txt"} {
		if _, err := os.Stat(filepath.Join(outside, name)); !errors.Is(err, os.ErrNotExist) {
			t.Fatalf("%s außerhalb angelegt", name)
		}
	}
	entries, _ := os.ReadDir(filepath.Join(dir, "out"))
	var names []string
	for _, entry := range entries {
		names = append(names, entry.Name())
	}
	if strings.Join(names, ",") != "good,victim-link" {
		t.Fatalf("Inhalt %v", names)
	}
}

func TestDecompressZipBomb(t *testing.T) {
	quota := &testQuota{limit: 64 * 1024}
	f, dir := newTestFS(t, quota)
	var buf bytes.Buffer
	writer := zip.NewWriter(&buf)
	part, err := writer.Create("bomb.bin")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := part.Write(make([]byte, 10*1024*1024)); err != nil {
		t.Fatal(err)
	}
	if err := writer.Close(); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "bomb.zip"), buf.Bytes(), 0o644); err != nil {
		t.Fatal(err)
	}
	quota.used = int64(buf.Len())
	_, err = f.Decompress(context.Background(), "/bomb.zip", "/", nil)
	expectError(t, err, ErrDiskFull)
	if _, err := os.Stat(filepath.Join(dir, "bomb.bin")); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("Teil der Bombe liegt im Volume")
	}
	if quota.used != int64(buf.Len()) {
		t.Fatalf("Kontingent nach Abbruch %d", quota.used)
	}
	_, err = f.Decompress(context.Background(), "/bomb.zip.txt", "/", nil)
	expectError(t, err, ErrArchive)
	writeFile(t, dir, "broken.zip", "kein zip")
	_, err = f.Decompress(context.Background(), "/broken.zip", "/", nil)
	expectError(t, err, ErrArchive)
}

func TestPublicAddress(t *testing.T) {
	for raw, want := range map[string]bool{
		"8.8.8.8": true, "2a00:1450:4001::1": true, "127.0.0.1": false, "10.1.2.3": false, "172.20.0.1": false,
		"192.168.1.1": false, "169.254.169.254": false, "100.64.0.1": false, "0.0.0.0": false, "::1": false,
		"::ffff:127.0.0.1": false, "fd00::1": false, "fe80::1": false, "224.0.0.1": false, "::": false,
	} {
		if got := PublicAddress(netip.MustParseAddr(raw)); got != want {
			t.Errorf("PublicAddress(%s) = %v", raw, got)
		}
	}
	for _, bad := range []string{"", "ftp://x/y", "file:///etc/passwd", "http://", "javascript:alert(1)", "http://" + strings.Repeat("a", 2100)} {
		if _, err := ParsePullURL(bad); err == nil {
			t.Errorf("ParsePullURL(%q) sollte scheitern", bad)
		}
	}
}

func TestPull(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/files/plugin%20v1.jar", "/files/plugin v1.jar":
			_, _ = io.WriteString(w, "plugin")
		case "/named":
			w.Header().Set("Content-Disposition", `attachment; filename="../../map.bsp"`)
			_, _ = io.WriteString(w, "map")
		case "/redirect":
			http.Redirect(w, r, "/named", http.StatusFound)
		case "/large":
			w.Header().Set("Content-Length", "100000")
			_, _ = w.Write(make([]byte, 100000))
		default:
			http.NotFound(w, r)
		}
	}))
	defer server.Close()
	quota := &testQuota{limit: 50_000}
	f, dir := newTestFS(t, quota)
	ctx := context.Background()
	pull := func(raw, dirName, name string) (string, error) {
		target, err := ParsePullURL(raw)
		if err != nil {
			return "", err
		}
		return f.Pull(ctx, target, dirName, name, nil)
	}
	written, err := pull(server.URL+"/files/plugin%20v1.jar", "/plugins", "")
	if err != nil || written != "/plugins/plugin v1.jar" || readFile(t, dir, "plugins/plugin v1.jar") != "plugin" {
		t.Fatalf("Download %q %v", written, err)
	}
	written, err = pull(server.URL+"/files/plugin%20v1.jar", "/plugins", "")
	if err != nil || written != "/plugins/plugin v1 (2).jar" {
		t.Fatalf("zweiter Download %q %v", written, err)
	}
	written, err = pull(server.URL+"/redirect", "/", "")
	if err != nil || written != "/map.bsp" {
		t.Fatalf("Weiterleitung %q %v", written, err)
	}
	written, err = pull(server.URL+"/named", "/", "eigener.bsp")
	if err != nil || written != "/eigener.bsp" {
		t.Fatalf("eigener Name %q %v", written, err)
	}
	_, err = pull(server.URL+"/large", "/", "")
	expectError(t, err, ErrDiskFull)
	_, err = pull(server.URL+"/fehlt", "/", "")
	expectError(t, err, ErrInvalidURL)

	strict, _ := newTestFS(t, nil)
	strict.pull.AllowPrivate = false
	target, _ := ParsePullURL(server.URL + "/named")
	_, err = strict.Pull(ctx, target, "/", "", nil)
	expectError(t, err, ErrInvalidURL)
}

func waitJob(t *testing.T, f *Filesystem, id string) Job {
	t.Helper()
	deadline := time.Now().Add(10 * time.Second)
	for time.Now().Before(deadline) {
		for _, job := range f.Jobs() {
			if job.ID == id && job.Status != JobRunning {
				return job
			}
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatal("Auftrag endet nicht")
	return Job{}
}

func TestJobs(t *testing.T) {
	f, dir := newTestFS(t, nil)
	writeFile(t, dir, "data/a.txt", strings.Repeat("a", 10000))
	job, err := f.StartCompress("/", []string{"data"}, FormatTarGz)
	if err != nil {
		t.Fatal(err)
	}
	done := waitJob(t, f, job.ID)
	if done.Status != JobCompleted || done.Total != 10000 || done.Done != 10000 || !strings.HasSuffix(done.Target, ".tar.gz") {
		t.Fatalf("Auftrag %+v", done)
	}
	job, err = f.StartDecompress(done.Target, "/out")
	if err != nil {
		t.Fatal(err)
	}
	if extracted := waitJob(t, f, job.ID); extracted.Status != JobCompleted || readFile(t, dir, "out/data/a.txt") != strings.Repeat("a", 10000) {
		t.Fatalf("Entpacken %+v", extracted)
	}
	job, err = f.StartDecompress("/fehlt.zip", "/")
	if err != nil {
		t.Fatal(err)
	}
	failed := waitJob(t, f, job.ID)
	if failed.Status != JobFailed || failed.ErrorCode == nil || *failed.ErrorCode != "file_not_found" {
		t.Fatalf("Fehler %+v", failed)
	}
	if _, err := f.StartDecompress("/a.rar", "/"); err == nil {
		t.Fatal("unbekanntes Format angenommen")
	}
	if _, err := f.StartPull("ftp://x", "/", ""); err == nil {
		t.Fatal("ftp angenommen")
	}
	expectError(t, f.CancelJob("fehlt"), ErrJobNotFound)

	// Laufende Aufträge sind begrenzt und lassen sich abbrechen.
	block := make(chan struct{})
	for i := range maxRunningJobs {
		if _, err := f.jobs.start(JobPull, fmt.Sprint(i), "", func(ctx context.Context, _ Progress) (JobResult, error) {
			select {
			case <-block:
				return JobResult{}, nil
			case <-ctx.Done():
				return JobResult{}, ctx.Err()
			}
		}); err != nil {
			t.Fatal(err)
		}
	}
	_, err = f.StartCompress("/", []string{"data"}, FormatZip)
	expectError(t, err, ErrTooManyJobs)
	var running Job
	for _, job := range f.Jobs() {
		if job.Status == JobRunning {
			running = job
		}
	}
	if err := f.CancelJob(running.ID); err != nil {
		t.Fatal(err)
	}
	if canceled := waitJob(t, f, running.ID); canceled.Status != JobCanceled {
		t.Fatalf("Abbruch %+v", canceled)
	}
	close(block)
	f.Close()
	if _, err := f.StartCompress("/", []string{"data"}, FormatZip); err == nil {
		t.Fatal("Auftrag nach Close angenommen")
	}
}

func TestPlaceAndHandle(t *testing.T) {
	quota := &testQuota{limit: 1000}
	f, dir := newTestFS(t, quota, "*.jar")
	temp := filepath.Join(t.TempDir(), "upload.part")
	if err := os.WriteFile(temp, []byte("hochgeladen"), 0o600); err != nil {
		t.Fatal(err)
	}
	entry, err := f.Place(temp, "/uploads/neu.txt")
	if err != nil || entry.Size != 11 || entry.Permissions != "644" {
		t.Fatalf("Place %+v %v", entry, err)
	}
	if readFile(t, dir, "uploads/neu.txt") != "hochgeladen" || quota.used != 11 {
		t.Fatal("Datei nicht verschoben")
	}
	if _, err := os.Stat(temp); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("Upload-Datei liegt noch da")
	}
	if err := os.WriteFile(temp, []byte("x"), 0o600); err != nil {
		t.Fatal(err)
	}
	_, err = f.Place(temp, "/plugin.jar")
	expectError(t, err, ErrDenied)
	_, err = f.Place(temp, "/uploads")
	expectError(t, err, ErrIsDirectory)
	if err := os.WriteFile(temp, make([]byte, 2000), 0o600); err != nil {
		t.Fatal(err)
	}
	_, err = f.Place(temp, "/zu-gross.bin")
	expectError(t, err, ErrDiskFull)

	handle, err := f.OpenFile("/sftp.bin", os.O_RDWR|os.O_CREATE|os.O_TRUNC, 0o644)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := handle.WriteAt(make([]byte, 500), 0); err != nil {
		t.Fatal(err)
	}
	if _, err := handle.WriteAt(make([]byte, 100), 450); err != nil {
		t.Fatal(err)
	}
	if quota.used != 11+550 {
		t.Fatalf("belegt %d", quota.used)
	}
	if _, err := handle.WriteAt(make([]byte, 600), 550); !errors.Is(err, ErrDiskFull) {
		t.Fatalf("Quota beim Schreiben: %v", err)
	}
	if err := handle.Truncate(100); err != nil || quota.used != 111 {
		t.Fatalf("Truncate %v, belegt %d", err, quota.used)
	}
	buf := make([]byte, 10)
	if n, err := handle.ReadAt(buf, 0); n != 10 || err != nil {
		t.Fatalf("ReadAt %d %v", n, err)
	}
	if err := handle.Close(); err != nil {
		t.Fatal(err)
	}
	reopened, err := f.OpenFile("/sftp.bin", os.O_WRONLY|os.O_TRUNC, 0)
	if err != nil {
		t.Fatal(err)
	}
	reopened.Close()
	if quota.used != 11 {
		t.Fatalf("O_TRUNC gibt nicht frei: %d", quota.used)
	}
	_, err = f.OpenFile("/plugin.jar", os.O_RDWR|os.O_CREATE, 0o644)
	expectError(t, err, ErrDenied)
	_, err = f.OpenFile("/uploads", os.O_RDONLY, 0)
	expectError(t, err, ErrIsDirectory)
}
