package configfiles

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func resolver(value string) string {
	return strings.NewReplacer("{{server.allocations.default.port}}", "25565", "{{env.MAX}}", "20").Replace(value)
}

func setup(t *testing.T, files map[string]string) (*os.Root, string) {
	t.Helper()
	dir := t.TempDir()
	for name, content := range files {
		full := filepath.Join(dir, name)
		if err := os.MkdirAll(filepath.Dir(full), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(full, []byte(content), 0o640); err != nil {
			t.Fatal(err)
		}
	}
	root, err := os.OpenRoot(dir)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { root.Close() })
	return root, dir
}

func read(t *testing.T, dir, name string) string {
	t.Helper()
	data, err := os.ReadFile(filepath.Join(dir, name))
	if err != nil {
		t.Fatal(err)
	}
	return string(data)
}

var owner = Owner{UID: os.Getuid(), GID: os.Getgid()}

func TestProperties(t *testing.T) {
	root, dir := setup(t, map[string]string{"server.properties": "#Kommentar\r\nserver-port=1\nmotd=Hallo\n"})
	err := Apply(root, []File{{Path: "server.properties", Parser: "properties", Replace: []Replacement{
		{Match: "server-port", Value: "{{server.allocations.default.port}}"},
		{Match: "max-players", Value: "{{env.MAX}}"},
	}}}, resolver, owner)
	if err != nil {
		t.Fatal(err)
	}
	want := "#Kommentar\nserver-port=25565\nmotd=Hallo\nmax-players=20\n"
	if got := read(t, dir, "server.properties"); got != want {
		t.Fatalf("got %q want %q", got, want)
	}
	if info, _ := os.Stat(filepath.Join(dir, "server.properties")); info.Mode().Perm() != 0o640 {
		t.Fatalf("Rechte geändert: %v", info.Mode().Perm())
	}
}

func TestMissingFileIsCreated(t *testing.T) {
	root, dir := setup(t, nil)
	err := Apply(root, []File{
		{Path: "cfg/new.properties", Parser: "properties", Replace: []Replacement{{Match: "a", Value: "1"}}},
		{Path: "missing.cfg", Parser: "file", Replace: []Replacement{{Match: "x", Value: "y"}}},
	}, resolver, owner)
	if err != nil {
		t.Fatal(err)
	}
	if got := read(t, dir, "cfg/new.properties"); got != "a=1\n" {
		t.Fatalf("got %q", got)
	}
	if _, err := os.Stat(filepath.Join(dir, "missing.cfg")); !os.IsNotExist(err) {
		t.Fatal("Parser file darf keine Datei anlegen")
	}
}

func TestFileParser(t *testing.T) {
	root, dir := setup(t, map[string]string{"server.cfg": "endpoint_add_tcp \"0.0.0.0:30120\"\nsv_hostname x\n"})
	err := Apply(root, []File{{Path: "server.cfg", Parser: "file", Replace: []Replacement{
		{Match: "endpoint_add_tcp", Value: "endpoint_add_tcp \"0.0.0.0:{{server.allocations.default.port}}\""},
	}}}, resolver, owner)
	if err != nil {
		t.Fatal(err)
	}
	if got := read(t, dir, "server.cfg"); got != "endpoint_add_tcp \"0.0.0.0:25565\"\nsv_hostname x\n" {
		t.Fatalf("got %q", got)
	}
}

func TestINI(t *testing.T) {
	root, dir := setup(t, map[string]string{"game.ini": "name=x\n\n[Server]\nPort = 1\n\n[Other]\nPort=2\n"})
	err := Apply(root, []File{{Path: "game.ini", Parser: "ini", Replace: []Replacement{
		{Match: "Server.Port", Value: "{{server.allocations.default.port}}"},
		{Match: "Server.Max", Value: "{{env.MAX}}"},
		{Match: "name", Value: "y"},
		{Match: "New.Key", Value: "v"},
	}}}, resolver, owner)
	if err != nil {
		t.Fatal(err)
	}
	want := "name=y\n\n[Server]\nPort = 25565\nMax=20\n\n[Other]\nPort=2\n\n[New]\nKey=v\n"
	if got := read(t, dir, "game.ini"); got != want {
		t.Fatalf("got %q want %q", got, want)
	}
}

func TestJSON(t *testing.T) {
	root, dir := setup(t, map[string]string{"config.json": `{"port": 1, "list": [{"host": "a"}, {"host": "b"}], "big": 12345678901234567890}`})
	err := Apply(root, []File{{Path: "config.json", Parser: "json", Replace: []Replacement{
		{Match: "port", Value: "{{server.allocations.default.port}}"},
		{Match: "list[1].host", Value: "c"},
		{Match: "nested.enabled", Value: "true"},
		{Match: "list.*.name", Value: "srv"},
	}}}, resolver, owner)
	if err != nil {
		t.Fatal(err)
	}
	want := `{
    "big": 12345678901234567890,
    "list": [
        {
            "host": "a",
            "name": "srv"
        },
        {
            "host": "c",
            "name": "srv"
        }
    ],
    "nested": {
        "enabled": true
    },
    "port": 25565
}
`
	if got := read(t, dir, "config.json"); got != want {
		t.Fatalf("got %s", got)
	}
}

func TestYAML(t *testing.T) {
	root, dir := setup(t, map[string]string{"config.yml": "# Kommentar bleibt\nlisteners:\n  - host: 0.0.0.0:25577\n    query_port: 1\nservers:\n  lobby:\n    address: localhost:1\n  game:\n    address: localhost:2\nmotd: \"x\"\n"})
	err := Apply(root, []File{{Path: "config.yml", Parser: "yaml", Replace: []Replacement{
		{Match: "listeners[0].host", Value: "0.0.0.0:{{server.allocations.default.port}}"},
		{Match: "listeners[0].query_port", Value: "{{server.allocations.default.port}}"},
		{Match: "servers.*.restricted", Value: "false"},
		{Match: "motd", Value: "true"},
	}}}, resolver, owner)
	if err != nil {
		t.Fatal(err)
	}
	got := read(t, dir, "config.yml")
	for _, want := range []string{"# Kommentar bleibt", "host: 0.0.0.0:25565", "query_port: 25565", "restricted: false", "motd: true"} {
		if !strings.Contains(got, want) {
			t.Fatalf("%q fehlt in:\n%s", want, got)
		}
	}
	if strings.Count(got, "restricted: false") != 2 {
		t.Fatalf("Platzhalter * nicht auf alle Einträge angewendet:\n%s", got)
	}
}

func TestPathsStayInsideRoot(t *testing.T) {
	root, dir := setup(t, nil)
	outside := t.TempDir()
	if err := os.Symlink(outside, filepath.Join(dir, "link")); err != nil {
		t.Fatal(err)
	}
	err := Apply(root, []File{
		{Path: "../../etc/evil.properties", Parser: "properties", Replace: []Replacement{{Match: "a", Value: "1"}}},
		{Path: "link/x.properties", Parser: "properties", Replace: []Replacement{{Match: "a", Value: "1"}}},
	}, resolver, owner)
	if _, statErr := os.Stat(filepath.Join(dir, "etc/evil.properties")); statErr != nil {
		t.Fatalf("../ muss im Server-Verzeichnis bleiben: %v", statErr)
	}
	if err == nil {
		t.Fatal("Symlink nach außen muss scheitern")
	}
	if entries, _ := os.ReadDir(outside); len(entries) != 0 {
		t.Fatal("Datei außerhalb geschrieben")
	}
}

func TestInvalidJSONAndXML(t *testing.T) {
	root, _ := setup(t, map[string]string{"bad.json": "{", "a.xml": "<a/>"})
	err := Apply(root, []File{
		{Path: "bad.json", Parser: "json", Replace: []Replacement{{Match: "a", Value: "1"}}},
		{Path: "a.xml", Parser: "xml", Replace: []Replacement{{Match: "a", Value: "1"}}},
	}, resolver, owner)
	if err == nil || !strings.Contains(err.Error(), "bad.json") || !strings.Contains(err.Error(), "a.xml") {
		t.Fatalf("beide Fehler erwartet, bekam %v", err)
	}
}
