// Package config liest und prüft /etc/gsp/config.yml.
package config

import (
	"bytes"
	"errors"
	"fmt"
	"io/fs"
	"net"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strings"

	"go.yaml.in/yaml/v3"
)

// DefaultPath ist der Ort der Konfiguration auf einer Node.
const DefaultPath = "/etc/gsp/config.yml"

// TLS-Modi: "acme" holt ein Let's-Encrypt-Zertifikat, "off" spricht HTTP (direkt oder hinter einem Reverse-Proxy).
const (
	TLSModeOff  = "off"
	TLSModeACME = "acme"
)

// Config entspricht der Datei, die das Panel unter Nodes → Konfiguration erzeugt.
type Config struct {
	UUID     string `yaml:"uuid"`
	TokenID  string `yaml:"token_id"`
	Token    string `yaml:"token"`
	PanelURL string `yaml:"panel_url"`
	API      API    `yaml:"api"`
	SFTP     SFTP   `yaml:"sftp"`
	System   System `yaml:"system"`
	Docker   Docker `yaml:"docker"`
}

// API beschreibt den HTTP-Server des Daemons.
type API struct {
	Host          string `yaml:"host"`
	Port          int    `yaml:"port"`
	UploadLimitMB int    `yaml:"upload_limit_mb"`
	TLS           TLS    `yaml:"tls"`
}

// TLS beschreibt, ob und wie der Daemon selbst TLS spricht.
type TLS struct {
	Mode   string `yaml:"mode"`
	Domain string `yaml:"domain"`
	// Email ist optional und wird Let's Encrypt für Ablaufwarnungen mitgeteilt.
	Email string `yaml:"email"`
	// HTTPPort ist der Port für die ACME-HTTP-01-Prüfung (Standard 80).
	HTTPPort int `yaml:"http_port"`
}

// SFTP beschreibt den SFTP-Server des Daemons.
type SFTP struct {
	Port int `yaml:"port"`
}

// System enthält Pfade auf der Node.
type System struct {
	DataDirectory string `yaml:"data_directory"`
}

// Docker beschreibt die Verbindung zum Docker-Daemon.
type Docker struct {
	Socket string `yaml:"socket"`
}

var (
	uuidPattern  = regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`)
	tokenPattern = regexp.MustCompile(`^[A-Za-z0-9_-]+$`)
	hostPattern  = regexp.MustCompile(`^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$`)
)

// Load liest die Datei, setzt Standardwerte und prüft alle Felder. Warnungen (z. B. zu offene
// Dateirechte) verhindern den Start nicht und werden vom Aufrufer protokolliert.
func Load(path string) (*Config, []string, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		return nil, nil, fmt.Errorf("Konfiguration %s nicht lesbar: %w", path, err)
	}
	cfg, err := Parse(data)
	if err != nil {
		return nil, nil, fmt.Errorf("%s: %w", path, err)
	}
	var warnings []string
	if info, statErr := os.Stat(path); statErr == nil && info.Mode().Perm()&0o077 != 0 {
		warnings = append(warnings, fmt.Sprintf(
			"%s ist für andere Nutzer lesbar (%s); die Datei enthält den Node-Token. Empfohlen: chmod 600 %s",
			path, info.Mode().Perm(), path))
	}
	return cfg, warnings, nil
}

// Parse dekodiert YAML (unbekannte Felder sind ein Fehler), setzt Standardwerte und prüft das Ergebnis.
func Parse(data []byte) (*Config, error) {
	var cfg Config
	decoder := yaml.NewDecoder(bytes.NewReader(data))
	decoder.KnownFields(true)
	if err := decoder.Decode(&cfg); err != nil {
		return nil, fmt.Errorf("ungültiges YAML: %w", err)
	}
	cfg.applyDefaults()
	if err := cfg.Validate(); err != nil {
		return nil, err
	}
	return &cfg, nil
}

func (c *Config) applyDefaults() {
	if c.API.Host == "" {
		c.API.Host = "0.0.0.0"
	}
	if c.API.UploadLimitMB == 0 {
		c.API.UploadLimitMB = 5120
	}
	if c.API.TLS.Mode == "" {
		c.API.TLS.Mode = TLSModeOff
	}
	if c.API.TLS.HTTPPort == 0 {
		c.API.TLS.HTTPPort = 80
	}
	if c.System.DataDirectory == "" {
		c.System.DataDirectory = "/var/lib/gsp"
	}
	if c.Docker.Socket == "" {
		c.Docker.Socket = "/var/run/docker.sock"
	}
	c.API.TLS.Domain = strings.ToLower(strings.TrimSpace(c.API.TLS.Domain))
}

// Validate prüft alle Felder und meldet sämtliche Fehler auf einmal.
func (c *Config) Validate() error {
	var errs []error
	fail := func(format string, args ...any) { errs = append(errs, fmt.Errorf(format, args...)) }

	if !uuidPattern.MatchString(c.UUID) {
		fail("uuid: keine gültige UUID")
	}
	if len(c.TokenID) < 8 || len(c.TokenID) > 64 || !tokenPattern.MatchString(c.TokenID) {
		fail("token_id: 8–64 Zeichen aus Buchstaben, Ziffern, - und _ erwartet")
	}
	if len(c.Token) < 32 || len(c.Token) > 256 || !tokenPattern.MatchString(c.Token) {
		fail("token: mindestens 32 Zeichen aus Buchstaben, Ziffern, - und _ erwartet")
	}
	if panel, err := url.Parse(c.PanelURL); err != nil || (panel.Scheme != "http" && panel.Scheme != "https") || panel.Host == "" {
		fail("panel_url: http(s)-Adresse erwartet, z. B. https://panel.example.com")
	}
	if net.ParseIP(c.API.Host) == nil {
		fail("api.host: IP-Adresse erwartet (0.0.0.0 für alle, 127.0.0.1 hinter einem Reverse-Proxy)")
	}
	if !validPort(c.API.Port) {
		fail("api.port: 1–65535 erwartet")
	}
	if c.API.UploadLimitMB < 1 || c.API.UploadLimitMB > 102400 {
		fail("api.upload_limit_mb: 1–102400 erwartet")
	}
	switch c.API.TLS.Mode {
	case TLSModeOff:
	case TLSModeACME:
		if net.ParseIP(c.API.TLS.Domain) != nil || !hostPattern.MatchString(c.API.TLS.Domain) {
			fail("api.tls.domain: Domain erwartet, z. B. node1.example.com (für ACME ist keine IP möglich)")
		}
		if !validPort(c.API.TLS.HTTPPort) {
			fail("api.tls.http_port: 1–65535 erwartet")
		} else if c.API.TLS.HTTPPort == c.API.Port {
			fail("api.tls.http_port: muss sich von api.port unterscheiden")
		}
	default:
		fail("api.tls.mode: %q ist unbekannt (erlaubt: off, acme)", c.API.TLS.Mode)
	}
	if !validPort(c.SFTP.Port) {
		fail("sftp.port: 1–65535 erwartet")
	} else if c.SFTP.Port == c.API.Port {
		fail("sftp.port: muss sich von api.port unterscheiden")
	}
	if !filepath.IsAbs(c.System.DataDirectory) {
		fail("system.data_directory: absoluter Pfad erwartet")
	}
	if !filepath.IsAbs(c.Docker.Socket) {
		fail("docker.socket: absoluter Pfad erwartet")
	}
	return errors.Join(errs...)
}

// Address ist die Adresse, auf der der API-Server lauscht.
func (c *Config) Address() string {
	return net.JoinHostPort(c.API.Host, fmt.Sprint(c.API.Port))
}

// MetricsFile ist der Ort, an dem der Metrik-Puffer einen Neustart überdauert.
func (c *Config) MetricsFile() string {
	return filepath.Join(c.System.DataDirectory, "metrics.json")
}

// CertDirectory ist der Cache für ACME-Zertifikate.
func (c *Config) CertDirectory() string {
	return filepath.Join(c.System.DataDirectory, "certs")
}

// EnsureDirectories legt das Datenverzeichnis an (nur für root zugänglich).
func (c *Config) EnsureDirectories() error {
	for _, dir := range []string{c.System.DataDirectory, c.CertDirectory()} {
		if err := os.MkdirAll(dir, 0o700); err != nil && !errors.Is(err, fs.ErrExist) {
			return fmt.Errorf("Verzeichnis %s nicht anlegbar: %w", dir, err)
		}
	}
	return nil
}

func validPort(port int) bool {
	return port >= 1 && port <= 65535
}
