// Package selfupdate aktualisiert den Daemon auf Anstoß des Panels.
//
// Der Daemon selbst läuft abgeschottet (ProtectSystem=strict) und darf seine Binary nicht ersetzen. Er lädt
// deshalb nur die neue Binary vom Panel, prüft Prüfsumme und Version und legt sie unter <data>/update ab.
// Die Datei "ready" startet über gsp-daemon-update.path den Dienst gsp-daemon-update.service, der als root
// "gsp-daemon apply-update" ausführt: Binary (und ggf. Unit) austauschen, Daemon neu starten und bei einem
// Fehlstart auf die alte Binary zurückfallen. Laufende Game-Server laufen dabei weiter.
package selfupdate

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
	"sync"
	"time"
)

// Zustände eines Updates (status.json).
const (
	StateIdle        = "idle"
	StateDownloading = "downloading"
	StateStaged      = "staged"
	StateApplying    = "applying"
	StateSucceeded   = "succeeded"
	StateFailed      = "failed"
)

const (
	statusFile  = "status.json"
	pendingFile = "pending.json"
	readyFile   = "ready"
	binaryFile  = "gsp-daemon.new"
	serviceFile = "gsp-daemon.service.new"
	// staleAfter: Ein Update, das so lange in einem Zwischenzustand hängt, gilt als abgebrochen.
	staleAfter = 30 * time.Minute
	// DefaultMaxBytes begrenzt die Downloads (die Binary ist etwa 20 MiB groß).
	DefaultMaxBytes int64 = 256 << 20
)

var (
	ErrBusy        = errors.New("Für diese Node läuft bereits ein Update.")
	ErrUnavailable = errors.New("Auf der Node fehlt der Update-Dienst (gsp-daemon-update.path). Führe install-daemon.sh einmal mit der neuen Version aus.")
	ErrNoBinary    = errors.New("Das Panel bietet keine Binary für die Architektur dieser Node an.")
	ErrInvalid     = errors.New("Update-Angaben ungültig.")
	ErrSameVersion = errors.New("Diese Version läuft bereits.")

	versionPattern = regexp.MustCompile(`^[0-9A-Za-z][0-9A-Za-z._+-]{0,63}$`)
	shaPattern     = regexp.MustCompile(`^[0-9a-f]{64}$`)
	namePattern    = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$`)
)

// File ist eine Datei, die das Panel unter /api/remote/daemon/files/{name} anbietet.
type File struct {
	Name   string `json:"name"`
	SHA256 string `json:"sha256"`
	Size   int64  `json:"size"`
}

func (f File) validate() error {
	if !namePattern.MatchString(f.Name) || !shaPattern.MatchString(f.SHA256) || f.Size <= 0 || f.Size > DefaultMaxBytes {
		return ErrInvalid
	}
	return nil
}

// Manifest beschreibt die Version, die das Panel mitbringt (daemonManifestSchema in packages/shared).
type Manifest struct {
	Version string `json:"version"`
	// Binaries je Plattform, z. B. "linux-amd64"
	Binaries map[string]File `json:"binaries"`
	// Service ist die systemd-Unit gsp-daemon.service passend zur Version (optional).
	Service *File `json:"service,omitempty"`
}

// Validate prüft Version und Dateien.
func (m Manifest) Validate() error {
	if !versionPattern.MatchString(m.Version) || len(m.Binaries) == 0 || len(m.Binaries) > 8 {
		return ErrInvalid
	}
	for platform, file := range m.Binaries {
		if !namePattern.MatchString(platform) || file.validate() != nil {
			return ErrInvalid
		}
	}
	if m.Service != nil && m.Service.validate() != nil {
		return ErrInvalid
	}
	return nil
}

// Status ist der Zustand des letzten Updates.
type Status struct {
	State string `json:"state"`
	// Version ist die Zielversion; leer im Zustand idle
	Version string    `json:"version"`
	Message string    `json:"message"`
	At      time.Time `json:"at"`
}

type pending struct {
	Version       string `json:"version"`
	BinarySHA256  string `json:"binarySha256"`
	ServiceSHA256 string `json:"serviceSha256,omitempty"`
}

// Fetcher lädt eine Datei vom Panel.
type Fetcher interface {
	DaemonFile(ctx context.Context, name string) (io.ReadCloser, error)
}

// Updater nimmt Updates im laufenden Daemon an.
type Updater struct {
	// Dir ist <data>/update
	Dir     string
	Current string
	Fetch   Fetcher
	// Platform ist z. B. "linux-amd64"
	Platform string
	// TriggerUnit muss existieren, sonst wendet niemand das Update an.
	TriggerUnit string
	MaxBytes    int64
	Logger      *slog.Logger
	Now         func() time.Time
	// RunVersion führt "<binary> version" aus (für Tests austauschbar).
	RunVersion func(ctx context.Context, binary string) (string, error)

	mu      sync.Mutex
	running bool
}

// Platform liefert die Plattform dieses Daemons.
func Platform() string { return runtime.GOOS + "-" + runtime.GOARCH }

func (u *Updater) now() time.Time {
	if u.Now != nil {
		return u.Now()
	}
	return time.Now()
}

// Available meldet, ob der Update-Dienst auf der Node eingerichtet ist.
func (u *Updater) Available() bool {
	if u.TriggerUnit == "" {
		return false
	}
	_, err := os.Stat(u.TriggerUnit)
	return err == nil
}

// Status liest den Zustand; ein hängengebliebener Zwischenzustand wird als Fehler gemeldet.
func (u *Updater) Status() Status {
	status := ReadStatus(u.Dir)
	if busy(status.State) && u.now().Sub(status.At) > staleAfter {
		u.mu.Lock()
		running := u.running
		u.mu.Unlock()
		if !running {
			status.State = StateFailed
			status.Message = "Das Update wurde nicht abgeschlossen (Zeitüberschreitung)."
		}
	}
	return status
}

func busy(state string) bool {
	return state == StateDownloading || state == StateStaged || state == StateApplying
}

// ReadStatus liest status.json; fehlt die Datei, ist nichts passiert.
func ReadStatus(dir string) Status {
	var status Status
	data, err := os.ReadFile(filepath.Join(dir, statusFile))
	if err != nil || json.Unmarshal(data, &status) != nil || status.State == "" {
		return Status{State: StateIdle}
	}
	return status
}

func writeStatus(dir string, status Status) error {
	data, err := json.Marshal(status)
	if err != nil {
		return err
	}
	return writeFileAtomic(filepath.Join(dir, statusFile), data, 0o600)
}

// Start prüft das Manifest und lädt im Hintergrund herunter.
func (u *Updater) Start(manifest Manifest) (Status, error) {
	if err := manifest.Validate(); err != nil {
		return Status{}, err
	}
	if manifest.Version == u.Current {
		return Status{}, ErrSameVersion
	}
	binary, ok := manifest.Binaries[u.Platform]
	if !ok {
		return Status{}, ErrNoBinary
	}
	if !u.Available() {
		return Status{}, ErrUnavailable
	}
	u.mu.Lock()
	defer u.mu.Unlock()
	if u.running {
		return Status{}, ErrBusy
	}
	current := ReadStatus(u.Dir)
	if busy(current.State) && u.now().Sub(current.At) <= staleAfter {
		return Status{}, ErrBusy
	}
	if err := os.MkdirAll(u.Dir, 0o700); err != nil {
		return Status{}, err
	}
	status := Status{State: StateDownloading, Version: manifest.Version, Message: "Lade die neue Version vom Panel …", At: u.now()}
	if err := writeStatus(u.Dir, status); err != nil {
		return Status{}, err
	}
	u.running = true
	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), 15*time.Minute)
		defer cancel()
		err := u.stage(ctx, manifest, binary)
		u.mu.Lock()
		u.running = false
		u.mu.Unlock()
		if err != nil {
			u.logger().Error("Update nicht vorbereitet", "version", manifest.Version, "error", err)
			_ = writeStatus(u.Dir, Status{State: StateFailed, Version: manifest.Version, Message: err.Error(), At: u.now()})
		}
	}()
	return status, nil
}

func (u *Updater) logger() *slog.Logger {
	if u.Logger != nil {
		return u.Logger
	}
	return slog.Default()
}

func (u *Updater) stage(ctx context.Context, manifest Manifest, binary File) error {
	for _, name := range []string{readyFile, pendingFile, binaryFile, serviceFile} {
		_ = os.Remove(filepath.Join(u.Dir, name))
	}
	binaryPath := filepath.Join(u.Dir, binaryFile)
	if err := u.download(ctx, binary, binaryPath, 0o755); err != nil {
		return fmt.Errorf("Binary: %w", err)
	}
	run := u.RunVersion
	if run == nil {
		run = runVersion
	}
	output, err := run(ctx, binaryPath)
	if err != nil {
		return fmt.Errorf("die neue Binary startet nicht: %w", err)
	}
	if !strings.Contains(" "+output+" ", " "+manifest.Version+" ") {
		return fmt.Errorf("die neue Binary meldet %q statt Version %s", strings.TrimSpace(output), manifest.Version)
	}
	next := pending{Version: manifest.Version, BinarySHA256: binary.SHA256}
	if manifest.Service != nil {
		if err := u.download(ctx, *manifest.Service, filepath.Join(u.Dir, serviceFile), 0o644); err != nil {
			return fmt.Errorf("systemd-Unit: %w", err)
		}
		next.ServiceSHA256 = manifest.Service.SHA256
	}
	data, err := json.Marshal(next)
	if err != nil {
		return err
	}
	if err := writeFileAtomic(filepath.Join(u.Dir, pendingFile), data, 0o600); err != nil {
		return err
	}
	if err := writeStatus(u.Dir, Status{State: StateStaged, Version: manifest.Version, Message: "Neue Version geprüft, wird installiert …", At: u.now()}); err != nil {
		return err
	}
	// Erst jetzt: Die Datei startet gsp-daemon-update.service.
	return writeFileAtomic(filepath.Join(u.Dir, readyFile), []byte(manifest.Version+"\n"), 0o600)
}

func (u *Updater) download(ctx context.Context, file File, target string, mode os.FileMode) error {
	limit := u.MaxBytes
	if limit <= 0 {
		limit = DefaultMaxBytes
	}
	if file.Size > limit {
		return errors.New("Datei zu groß")
	}
	body, err := u.Fetch.DaemonFile(ctx, file.Name)
	if err != nil {
		return err
	}
	defer body.Close()
	temp, err := os.CreateTemp(u.Dir, ".download-*")
	if err != nil {
		return err
	}
	defer os.Remove(temp.Name())
	hash := sha256.New()
	written, err := io.Copy(io.MultiWriter(temp, hash), io.LimitReader(body, file.Size+1))
	if err != nil {
		temp.Close()
		return err
	}
	if written != file.Size {
		temp.Close()
		return fmt.Errorf("%d statt %d Bytes erhalten", written, file.Size)
	}
	if sum := hex.EncodeToString(hash.Sum(nil)); sum != file.SHA256 {
		temp.Close()
		return errors.New("Prüfsumme stimmt nicht")
	}
	if err := temp.Chmod(mode); err != nil {
		temp.Close()
		return err
	}
	if err := temp.Close(); err != nil {
		return err
	}
	return os.Rename(temp.Name(), target)
}

func runVersion(ctx context.Context, binary string) (string, error) {
	ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	output, err := exec.CommandContext(ctx, binary, "version").Output()
	return string(output), err
}

func fileSHA256(path string) (string, error) {
	file, err := os.Open(path)
	if err != nil {
		return "", err
	}
	defer file.Close()
	hash := sha256.New()
	if _, err := io.Copy(hash, file); err != nil {
		return "", err
	}
	return hex.EncodeToString(hash.Sum(nil)), nil
}

func writeFileAtomic(path string, data []byte, mode os.FileMode) error {
	temp, err := os.CreateTemp(filepath.Dir(path), "."+filepath.Base(path)+".*")
	if err != nil {
		return err
	}
	defer os.Remove(temp.Name())
	if _, err := temp.Write(data); err != nil {
		temp.Close()
		return err
	}
	if err := temp.Chmod(mode); err != nil {
		temp.Close()
		return err
	}
	if err := temp.Sync(); err != nil {
		temp.Close()
		return err
	}
	if err := temp.Close(); err != nil {
		return err
	}
	return os.Rename(temp.Name(), path)
}

// copyFile schreibt src atomar nach dst (gleiches Verzeichnis wie dst für das Umbenennen).
func copyFile(src, dst string, mode os.FileMode) error {
	data, err := os.ReadFile(src)
	if err != nil {
		return err
	}
	return writeFileAtomic(dst, data, mode)
}
