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
	"time"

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
	Import   Import `yaml:"import"`
}

// Import beschreibt, woher der Daemon Server aus einem anderen Panel übernimmt.
type Import struct {
	// PelicanVolumes ist das Datenverzeichnis von Wings (dort data: in /etc/pelican/config.yml).
	PelicanVolumes string `yaml:"pelican_volumes"`
	// PterodactylVolumes ist das Datenverzeichnis von Wings unter Pterodactyl; der Import sucht dort,
	// wenn ein Server unter PelicanVolumes fehlt.
	PterodactylVolumes string `yaml:"pterodactyl_volumes"`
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
	// Host ist die Adresse, auf der SFTP lauscht (Standard 0.0.0.0). Anders als die API steht SFTP nie
	// hinter dem HTTP-Proxy und muss deshalb von außen erreichbar sein.
	Host string `yaml:"host"`
	Port int    `yaml:"port"`
}

// System enthält Pfade und Laufzeitwerte auf der Node.
type System struct {
	DataDirectory string `yaml:"data_directory"`
	// ContainerUID/GID: Nutzer, unter dem Game-Server laufen und dem ihre Dateien gehören.
	ContainerUID int `yaml:"container_uid"`
	ContainerGID int `yaml:"container_gid"`
	// StopTimeoutSeconds: so lange wartet der Daemon nach dem Stoppbefehl, bevor er SIGTERM schickt.
	StopTimeoutSeconds int `yaml:"stop_timeout_seconds"`
	// Timezone wird Containern als TZ mitgegeben und bestimmt den Tageswechsel der Konsolen-Logs.
	Timezone string `yaml:"timezone"`
	// LogRetentionDays: so viele Tage bleiben die Konsolen-Logs jedes Servers erhalten.
	LogRetentionDays int `yaml:"log_retention_days"`
}

// Docker beschreibt die Verbindung zum Docker-Daemon und die Container-Vorgaben.
type Docker struct {
	Socket string `yaml:"socket"`
	// Network ist das Bridge-Netz, in dem alle Game-Server der Node laufen.
	Network string `yaml:"network"`
	// PidsLimit begrenzt die Prozesse pro Container.
	PidsLimit int `yaml:"pids_limit"`
	// TmpfsSizeMB ist die Größe von /tmp im Container.
	TmpfsSizeMB int `yaml:"tmpfs_size_mb"`
	// InstallerMemoryMB ist die Mindestgröße des Arbeitsspeichers für Install-Container.
	InstallerMemoryMB int `yaml:"installer_memory_mb"`
}

var (
	uuidPattern     = regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`)
	tokenPattern    = regexp.MustCompile(`^[A-Za-z0-9_-]+$`)
	networkPattern  = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$`)
	timezonePattern = regexp.MustCompile(`^[A-Za-z0-9_+-]+(/[A-Za-z0-9_+-]+)*$`)
	hostPattern     = regexp.MustCompile(`^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$`)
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
	if c.SFTP.Host == "" {
		c.SFTP.Host = "0.0.0.0"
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
	if c.Docker.Network == "" {
		c.Docker.Network = "gsp0"
	}
	if c.Docker.PidsLimit == 0 {
		c.Docker.PidsLimit = 512
	}
	if c.Docker.TmpfsSizeMB == 0 {
		c.Docker.TmpfsSizeMB = 100
	}
	if c.Docker.InstallerMemoryMB == 0 {
		c.Docker.InstallerMemoryMB = 1024
	}
	if c.System.ContainerUID == 0 {
		c.System.ContainerUID = 988
	}
	if c.System.ContainerGID == 0 {
		c.System.ContainerGID = 988
	}
	if c.System.StopTimeoutSeconds == 0 {
		c.System.StopTimeoutSeconds = 60
	}
	if c.System.Timezone == "" {
		c.System.Timezone = "Etc/UTC"
	}
	if c.System.LogRetentionDays == 0 {
		c.System.LogRetentionDays = 14
	}
	if c.Import.PterodactylVolumes == "" {
		c.Import.PterodactylVolumes = "/var/lib/pterodactyl/volumes"
	}
	if c.Import.PelicanVolumes == "" {
		c.Import.PelicanVolumes = "/var/lib/pelican/volumes"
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
	if net.ParseIP(c.SFTP.Host) == nil {
		fail("sftp.host: IP-Adresse erwartet")
	}
	if !filepath.IsAbs(c.System.DataDirectory) {
		fail("system.data_directory: absoluter Pfad erwartet")
	}
	if !filepath.IsAbs(c.Docker.Socket) {
		fail("docker.socket: absoluter Pfad erwartet")
	}
	if !networkPattern.MatchString(c.Docker.Network) {
		fail("docker.network: 1–64 Zeichen aus Buchstaben, Ziffern, ., - und _ erwartet")
	}
	if c.Docker.PidsLimit < 16 || c.Docker.PidsLimit > 65536 {
		fail("docker.pids_limit: 16–65536 erwartet")
	}
	if c.Docker.TmpfsSizeMB < 1 || c.Docker.TmpfsSizeMB > 65536 {
		fail("docker.tmpfs_size_mb: 1–65536 erwartet")
	}
	if c.Docker.InstallerMemoryMB < 128 || c.Docker.InstallerMemoryMB > 1048576 {
		fail("docker.installer_memory_mb: 128–1048576 erwartet")
	}
	if c.System.ContainerUID < 1 || c.System.ContainerUID > 65535 || c.System.ContainerGID < 1 || c.System.ContainerGID > 65535 {
		fail("system.container_uid/container_gid: 1–65535 erwartet (nicht root)")
	}
	if c.System.StopTimeoutSeconds < 1 || c.System.StopTimeoutSeconds > 3600 {
		fail("system.stop_timeout_seconds: 1–3600 erwartet")
	}
	if !timezonePattern.MatchString(c.System.Timezone) {
		fail("system.timezone: Zeitzone wie Europe/Berlin erwartet")
	} else if _, err := time.LoadLocation(c.System.Timezone); err != nil {
		fail("system.timezone: Zeitzone %q ist unbekannt", c.System.Timezone)
	}
	if c.System.LogRetentionDays < 1 || c.System.LogRetentionDays > 365 {
		fail("system.log_retention_days: 1–365 erwartet")
	}
	for _, volumes := range []struct{ key, path, example string }{
		{"import.pelican_volumes", c.Import.PelicanVolumes, "/var/lib/pelican/volumes"},
		{"import.pterodactyl_volumes", c.Import.PterodactylVolumes, "/var/lib/pterodactyl/volumes"},
	} {
		if !filepath.IsAbs(volumes.path) || filepath.Clean(volumes.path) == "/" {
			fail("%s: absoluter Pfad erwartet, z. B. %s", volumes.key, volumes.example)
		} else if dataDir := filepath.Clean(c.System.DataDirectory); filepath.Clean(volumes.path) == dataDir ||
			strings.HasPrefix(filepath.Clean(volumes.path)+"/", dataDir+"/") {
			fail("%s: darf nicht im Datenverzeichnis des Daemons liegen", volumes.key)
		}
	}
	return errors.Join(errs...)
}

// Address ist die Adresse, auf der der API-Server lauscht.
func (c *Config) Address() string {
	return net.JoinHostPort(c.API.Host, fmt.Sprint(c.API.Port))
}

// SFTPAddress ist die Adresse des SFTP-Servers.
func (c *Config) SFTPAddress() string {
	return net.JoinHostPort(c.SFTP.Host, fmt.Sprint(c.SFTP.Port))
}

// SFTPHostKeyFile ist der Host-Schlüssel des SFTP-Servers; er entsteht beim ersten Start.
func (c *Config) SFTPHostKeyFile() string {
	return filepath.Join(c.System.DataDirectory, "sftp_host_ed25519")
}

// MetricsFile ist der Ort, an dem der Metrik-Puffer einen Neustart überdauert.
func (c *Config) MetricsFile() string {
	return filepath.Join(c.System.DataDirectory, "metrics.json")
}

// ServersDirectory enthält die gespeicherte Konfiguration jedes Servers (<uuid>.json).
func (c *Config) ServersDirectory() string {
	return filepath.Join(c.System.DataDirectory, "servers")
}

// VolumesDirectory enthält die Dateien der Game-Server (<uuid>/ wird zu /home/container).
func (c *Config) VolumesDirectory() string {
	return filepath.Join(c.System.DataDirectory, "volumes")
}

// LogsDirectory enthält je Server Install-Log und Konsolen-Logs (<uuid>/install.log, <uuid>/console-<datum>.log).
func (c *Config) LogsDirectory() string {
	return filepath.Join(c.System.DataDirectory, "logs")
}

// InstallDirectory enthält während einer Installation das Skript (<uuid>/install.sh).
func (c *Config) InstallDirectory() string {
	return filepath.Join(c.System.DataDirectory, "install")
}

// UploadsDirectory enthält unfertige Uploads; es liegt im Datenverzeichnis, damit fertige Dateien
// ohne Kopieren ins Volume verschoben werden können.
func (c *Config) UploadsDirectory() string {
	return filepath.Join(c.System.DataDirectory, "uploads")
}

// BackupsDirectory enthält lokale Backups (<uuid>.tar.gz).
func (c *Config) BackupsDirectory() string {
	return filepath.Join(c.System.DataDirectory, "backups")
}

// TempDirectory nimmt Zwischendateien auf, z. B. wenn ein Backup-Ziel die Größe vorab kennen muss.
func (c *Config) TempDirectory() string {
	return filepath.Join(c.System.DataDirectory, "tmp")
}

// ImportsDirectory hält den Fortschritt übernommener Server (<uuid>.json), solange der Rückweg zu
// Pelican offen ist.
func (c *Config) ImportsDirectory() string {
	return filepath.Join(c.System.DataDirectory, "imports")
}

// TransfersDirectory hält den Zustand laufender Server-Transfers (<uuid>.json).
func (c *Config) TransfersDirectory() string {
	return filepath.Join(c.System.DataDirectory, "transfers")
}

// GitDirectory hält je Server den zuletzt geholten Commit verbundener GitHub-Repositories (<uuid>.json).
func (c *Config) GitDirectory() string {
	return filepath.Join(c.System.DataDirectory, "git")
}

// UpdateDirectory hält ein vom Panel geladenes Update, bis gsp-daemon-update.service es installiert.
func (c *Config) UpdateDirectory() string {
	return filepath.Join(c.System.DataDirectory, "update")
}

// CertDirectory ist der Cache für ACME-Zertifikate.
func (c *Config) CertDirectory() string {
	return filepath.Join(c.System.DataDirectory, "certs")
}

// EnsureDirectories legt das Datenverzeichnis an (nur für root zugänglich).
func (c *Config) EnsureDirectories() error {
	for _, dir := range []string{c.System.DataDirectory, c.CertDirectory(), c.ServersDirectory(), c.LogsDirectory(), c.InstallDirectory(), c.UploadsDirectory(), c.GitDirectory()} {
		if err := os.MkdirAll(dir, 0o700); err != nil && !errors.Is(err, fs.ErrExist) {
			return fmt.Errorf("Verzeichnis %s nicht anlegbar: %w", dir, err)
		}
	}
	// Volumes müssen für den Container-Nutzer durchquerbar sein; die Unterordner gehören ihm selbst.
	if err := os.MkdirAll(c.VolumesDirectory(), 0o711); err != nil && !errors.Is(err, fs.ErrExist) {
		return fmt.Errorf("Verzeichnis %s nicht anlegbar: %w", c.VolumesDirectory(), err)
	}
	if err := os.Chmod(c.VolumesDirectory(), 0o711); err != nil {
		return fmt.Errorf("Rechte für %s nicht setzbar: %w", c.VolumesDirectory(), err)
	}
	return nil
}

func validPort(port int) bool {
	return port >= 1 && port <= 65535
}
