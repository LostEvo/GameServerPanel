// Package server verwaltet die Game-Server einer Node: Konfiguration, Installation und Power-Zustand.
package server

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"regexp"
	"strings"

	"github.com/lostevo/gameserverpanel/daemon/internal/configfiles"
	"github.com/lostevo/gameserverpanel/daemon/internal/gitsync"
)

// Allocation ist eine IP-Port-Kombination der Node.
type Allocation struct {
	IP   string `json:"ip"`
	Port int    `json:"port"`
}

// Stop beschreibt, wie der Server angehalten wird: per Konsolenbefehl oder Signal.
type Stop struct {
	Type  string `json:"type"`
	Value string `json:"value"`
}

// Limits sind die Ressourcengrenzen des Containers.
type Limits struct {
	Memory    int     `json:"memory"`
	Swap      int     `json:"swap"`
	Disk      int     `json:"disk"`
	IO        int     `json:"io"`
	CPU       int     `json:"cpu"`
	Threads   *string `json:"threads"`
	OOMKiller bool    `json:"oomKiller"`
}

// Allocations enthält die Standard-Allocation und alle Port-Freigaben.
type Allocations struct {
	Default  Allocation   `json:"default"`
	Mappings []Allocation `json:"mappings"`
}

// Install beschreibt den Install-Container.
type Install struct {
	Image      string `json:"image"`
	Entrypoint string `json:"entrypoint"`
	Script     string `json:"script"`
}

// CrashRestart steuert den automatischen Neustart nach Abstürzen.
type CrashRestart struct {
	Enabled bool `json:"enabled"`
	Max     int  `json:"max"`
}

// Config ist die Konfiguration, die das Panel schickt (daemonServerConfigSchema in packages/shared).
type Config struct {
	UUID         string             `json:"uuid"`
	Suspended    bool               `json:"suspended"`
	Image        string             `json:"image"`
	Startup      string             `json:"startup"`
	Environment  map[string]string  `json:"environment"`
	Stop         Stop               `json:"stop"`
	StartupDone  []string           `json:"startupDone"`
	ConfigFiles  []configfiles.File `json:"configFiles"`
	Limits       Limits             `json:"limits"`
	Allocations  Allocations        `json:"allocations"`
	Install      Install            `json:"install"`
	CrashRestart CrashRestart       `json:"crashRestart"`
	// FileDenylist sperrt Dateien für Dateimanager und SFTP (Muster wie .gitignore, siehe files.Denylist).
	FileDenylist []string `json:"fileDenylist"`
	// Git sind GitHub-Repositories, die vor jedem Start in Unterordner geholt werden.
	Git []gitsync.Repo `json:"git,omitempty"`
}

// MaxGitRepos ist die Höchstzahl an Repositories pro Server.
const MaxGitRepos = 10

var (
	uuidPattern    = regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`)
	envKeyPattern  = regexp.MustCompile(`^[A-Za-z_][A-Za-z0-9_]{0,190}$`)
	imagePattern   = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._\-/:@]{0,190}$`)
	threadsPattern = regexp.MustCompile(`^\d+(-\d+)?(,\d+(-\d+)?)*$`)
	stopSignals    = map[string]bool{"SIGINT": true, "SIGTERM": true, "SIGKILL": true}
)

// reservedEnv setzt der Daemon selbst; das Panel darf sie nicht überschreiben.
var reservedEnv = map[string]bool{
	"STARTUP": true, "SERVER_MEMORY": true, "SERVER_IP": true, "SERVER_PORT": true,
	"SERVER_UUID": true, "UUID": true, "HOME": true, "USER": true, "ENV": true, "TZ": true,
}

// ParseConfig liest eine Konfiguration (unbekannte Felder sind ein Fehler) und prüft sie.
func ParseConfig(data []byte) (Config, error) {
	var cfg Config
	decoder := json.NewDecoder(bytes.NewReader(data))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&cfg); err != nil {
		return Config{}, fmt.Errorf("ungültige Server-Konfiguration: %w", err)
	}
	if err := cfg.Validate(); err != nil {
		return Config{}, err
	}
	return cfg, nil
}

// Validate prüft die Felder, die der Daemon für Docker und Dateisystem verwendet.
func (c *Config) Validate() error {
	var errs []error
	fail := func(format string, args ...any) { errs = append(errs, fmt.Errorf(format, args...)) }
	if !uuidPattern.MatchString(c.UUID) {
		fail("uuid: keine gültige UUID")
	}
	if !imagePattern.MatchString(c.Image) {
		fail("image: ungültig")
	}
	if strings.TrimSpace(c.Startup) == "" {
		fail("startup: fehlt")
	}
	for key := range c.Environment {
		if !envKeyPattern.MatchString(key) {
			fail("environment: ungültiger Name %q", key)
		} else if reservedEnv[strings.ToUpper(key)] || strings.HasPrefix(strings.ToUpper(key), "P_SERVER_") {
			fail("environment: %s ist reserviert", key)
		}
	}
	switch c.Stop.Type {
	case "command":
		if strings.TrimSpace(c.Stop.Value) == "" {
			fail("stop.value: fehlt")
		}
	case "signal":
		if !stopSignals[c.Stop.Value] {
			fail("stop.value: unbekanntes Signal %q", c.Stop.Value)
		}
	default:
		fail("stop.type: command oder signal erwartet")
	}
	if c.Limits.Memory < 0 || c.Limits.Swap < -1 || c.Limits.Disk < 0 || c.Limits.CPU < 0 {
		fail("limits: negative Werte")
	}
	if c.Limits.IO < 10 || c.Limits.IO > 1000 {
		fail("limits.io: 10–1000 erwartet")
	}
	if c.Limits.Threads != nil && !threadsPattern.MatchString(*c.Limits.Threads) {
		fail("limits.threads: Format wie 0-3 oder 1,3 erwartet")
	}
	if len(c.Allocations.Mappings) == 0 {
		fail("allocations.mappings: mindestens eine Allocation erwartet")
	}
	for _, allocation := range append([]Allocation{c.Allocations.Default}, c.Allocations.Mappings...) {
		if net.ParseIP(allocation.IP) == nil || allocation.Port < 1 || allocation.Port > 65535 {
			fail("allocations: ungültige Adresse %s:%d", allocation.IP, allocation.Port)
		}
	}
	if !imagePattern.MatchString(c.Install.Image) {
		fail("install.image: ungültig")
	}
	if strings.TrimSpace(c.Install.Entrypoint) == "" || strings.ContainsAny(c.Install.Entrypoint, " \t\n") {
		fail("install.entrypoint: ein Programmname wie bash erwartet")
	}
	if c.CrashRestart.Max < 0 || c.CrashRestart.Max > 20 {
		fail("crashRestart.max: 0–20 erwartet")
	}
	if len(c.FileDenylist) > 200 {
		fail("fileDenylist: höchstens 200 Muster")
	}
	for _, pattern := range c.FileDenylist {
		if pattern == "" || len(pattern) > 255 {
			fail("fileDenylist: Muster mit 1–255 Zeichen erwartet")
			break
		}
	}
	if len(c.Git) > MaxGitRepos {
		fail("git: höchstens %d Repositories", MaxGitRepos)
	}
	ids := map[string]bool{}
	for _, repo := range c.Git {
		if err := repo.Validate(); err != nil {
			fail("git: %v", err)
		} else if ids[repo.ID] {
			fail("git: doppelte id %s", repo.ID)
		}
		ids[repo.ID] = true
	}
	return errors.Join(errs...)
}
