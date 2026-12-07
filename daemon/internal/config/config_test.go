package config

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// Entspricht der Ausgabe von renderNodeConfig im Panel (apps/panel/src/server/services/node-config.ts).
const panelConfig = `# GameServerPanel-Daemon – /etc/gsp/config.yml
# Node: node1
uuid: "760d1212-33de-4874-a780-0842a062804b"
token_id: "2emqy4qc2an8c8ua"
token: "GIe0A_L8w2jbhEXmq5xsNGtKH4H6KxjzMeqBdhbIltY"
panel_url: "https://gsp.lostevo.de"
api:
  host: "0.0.0.0"
  port: 8443
  upload_limit_mb: 5120
  tls:
    mode: "acme"
    domain: "node1.lostevo.de"
sftp:
  port: 2022
system:
  data_directory: "/var/lib/gsp"
`

func TestParsePanelConfig(t *testing.T) {
	cfg, err := Parse([]byte(panelConfig))
	if err != nil {
		t.Fatalf("Parse: %v", err)
	}
	if cfg.API.TLS.Mode != TLSModeACME || cfg.API.TLS.Domain != "node1.lostevo.de" {
		t.Errorf("TLS = %+v", cfg.API.TLS)
	}
	if cfg.API.TLS.HTTPPort != 80 || cfg.Docker.Socket != "/var/run/docker.sock" {
		t.Errorf("Standardwerte fehlen: %+v %+v", cfg.API.TLS, cfg.Docker)
	}
	if cfg.Address() != "0.0.0.0:8443" {
		t.Errorf("Address = %s", cfg.Address())
	}
	if cfg.MetricsFile() != "/var/lib/gsp/metrics.json" {
		t.Errorf("MetricsFile = %s", cfg.MetricsFile())
	}
}

func TestParseProxyConfig(t *testing.T) {
	input := strings.Replace(panelConfig, "  host: \"0.0.0.0\"\n  port: 8443", "  host: \"127.0.0.1\"\n  port: 8080", 1)
	input = strings.Replace(input, "    mode: \"acme\"\n    domain: \"node1.lostevo.de\"\n", "    mode: \"off\"\n", 1)
	cfg, err := Parse([]byte(input))
	if err != nil {
		t.Fatalf("Parse: %v", err)
	}
	if cfg.API.TLS.Mode != TLSModeOff || cfg.Address() != "127.0.0.1:8080" {
		t.Errorf("unerwartet: %s %s", cfg.API.TLS.Mode, cfg.Address())
	}
}

func TestParseReportsAllErrors(t *testing.T) {
	input := `uuid: "kaputt"
token_id: "x"
token: "kurz"
panel_url: "ftp://panel"
api:
  host: "localhost"
  port: 2022
  tls:
    mode: "acme"
    domain: "1.2.3.4"
sftp:
  port: 2022
system:
  data_directory: "relativ"
`
	_, err := Parse([]byte(input))
	if err == nil {
		t.Fatal("Fehler erwartet")
	}
	for _, field := range []string{"uuid", "token_id", "token:", "panel_url", "api.host", "api.tls.domain", "sftp.port", "system.data_directory"} {
		if !strings.Contains(err.Error(), field) {
			t.Errorf("Fehler für %s fehlt in:\n%v", field, err)
		}
	}
}

func TestParseRejectsUnknownFields(t *testing.T) {
	_, err := Parse([]byte(panelConfig + "unbekannt: 1\n"))
	if err == nil || !strings.Contains(err.Error(), "unbekannt") {
		t.Fatalf("Fehler für unbekanntes Feld erwartet, bekam %v", err)
	}
}

func TestParseRejectsUnquotedBooleanMode(t *testing.T) {
	// Ohne Anführungszeichen ist off in YAML 1.1 ein Boolean; yaml.v3 liest es als Zeichenkette "off".
	input := strings.Replace(panelConfig, "    mode: \"acme\"\n    domain: \"node1.lostevo.de\"\n", "    mode: off\n", 1)
	cfg, err := Parse([]byte(input))
	if err != nil {
		t.Fatalf("Parse: %v", err)
	}
	if cfg.API.TLS.Mode != TLSModeOff {
		t.Errorf("Mode = %q", cfg.API.TLS.Mode)
	}
}

func TestLoadWarnsAboutPermissions(t *testing.T) {
	path := filepath.Join(t.TempDir(), "config.yml")
	if err := os.WriteFile(path, []byte(panelConfig), 0o644); err != nil {
		t.Fatal(err)
	}
	_, warnings, err := Load(path)
	if err != nil {
		t.Fatalf("Load: %v", err)
	}
	if len(warnings) != 1 || !strings.Contains(warnings[0], "chmod 600") {
		t.Errorf("Warnung erwartet, bekam %v", warnings)
	}
	if err := os.Chmod(path, 0o600); err != nil {
		t.Fatal(err)
	}
	if _, warnings, _ = Load(path); len(warnings) != 0 {
		t.Errorf("keine Warnung erwartet, bekam %v", warnings)
	}
}

func TestImportDefaultsAndValidation(t *testing.T) {
	cfg, err := Parse([]byte(panelConfig))
	if err != nil {
		t.Fatal(err)
	}
	if cfg.Import.PelicanVolumes != "/var/lib/pelican/volumes" || cfg.ImportsDirectory() != "/var/lib/gsp/imports" {
		t.Errorf("Import = %+v, %s", cfg.Import, cfg.ImportsDirectory())
	}
	for value, ok := range map[string]bool{
		"/srv/pelican/data":     true,
		"relative/volumes":      false,
		"/":                     false,
		"/var/lib/gsp":          false,
		"/var/lib/gsp/volumes":  false,
		"/var/lib/gsp-pelican/": true,
	} {
		_, err := Parse([]byte(panelConfig + "import:\n  pelican_volumes: \"" + value + "\"\n"))
		if (err == nil) != ok {
			t.Errorf("pelican_volumes %q: %v", value, err)
		}
	}
}
