// Package pelican übernimmt die Dateien von Game-Servern aus Pelican (Wings) auf diese Node und gibt
// sie auf Wunsch zurück. Ein Server-Ordner wird verschoben, nicht kopiert: Liegen beide Verzeichnisse
// im selben Dateisystem, ist das sofort erledigt; sonst kopiert der Daemon und löscht danach das Original.
//
// Der Fortschritt steht in <imports>/<uuid>.json und übersteht Neustarts. Jeder Schritt ist so
// angelegt, dass ein abgebrochener Lauf mit derselben Aktion sicher fortgesetzt werden kann:
//
//	move    Quelle vollständig, Ziel ggf. unvollständig  → Ziel löschen, neu beginnen
//	remove  Ziel vollständig, Quelle ggf. halb gelöscht  → Rest der Quelle löschen
//	chown   Ziel vollständig, Quelle weg                 → Besitzrechte erneut setzen
package pelican

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"log/slog"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"time"

	"github.com/lostevo/gameserverpanel/daemon/internal/server"
)

// Zustände eines Servers aus Sicht des Imports (daemonImportStatusSchema in packages/shared).
const (
	StateNone      = "none"
	StateMoving    = "moving"
	StateImported  = "imported"
	StateReverting = "reverting"
	StateFailed    = "failed"
)

// Richtungen eines Umzugs.
const (
	DirectionImport = "import"
	DirectionRevert = "revert"
)

// Verfahren, mit dem die Dateien bewegt wurden.
const (
	MethodRename = "rename"
	MethodCopy   = "copy"
)

const (
	phaseMove   = "move"
	phaseRemove = "remove"
	phaseChown  = "chown"
)

// Zustand des Pelican-Containers (Wings benennt ihn nach der Server-UUID).
const (
	ContainerMissing = "missing"
	ContainerStopped = "stopped"
	ContainerRunning = "running"
	ContainerUnknown = "unknown"
)

var uuidPattern = regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`)

// Fehler mit Code für die API.
var (
	ErrSourceMissing  = &server.Error{Code: "import_source_missing", Status: http.StatusNotFound, Message: "Unter Pelican gibt es keinen Ordner für diesen Server."}
	ErrSourceInvalid  = &server.Error{Code: "import_source_invalid", Status: http.StatusConflict, Message: "Der Pelican-Ordner ist kein normales Verzeichnis."}
	ErrPelicanRunning = &server.Error{Code: "import_pelican_running", Status: http.StatusConflict, Message: "Der Server läuft noch in Pelican. Stoppe ihn dort zuerst."}
	ErrTargetNotEmpty = &server.Error{Code: "import_target_not_empty", Status: http.StatusConflict, Message: "Das Zielverzeichnis enthält bereits Dateien."}
	ErrInvalidState   = &server.Error{Code: "import_invalid_state", Status: http.StatusConflict, Message: "Diese Aktion passt nicht zum aktuellen Stand des Umzugs."}
	ErrBusy           = &server.Error{Code: "import_busy", Status: http.StatusConflict, Message: "Für diesen Server läuft bereits ein Umzug."}
)

// Target ist der Server auf dieser Node, dessen Volume befüllt bzw. geleert wird.
type Target interface {
	VolumePath() string
	BeginImport() error
	EndImport()
}

// ContainerInspector fragt den Zustand eines Containers ab (server.Runtime erfüllt das).
type ContainerInspector interface {
	InspectContainer(ctx context.Context, name string) (server.ContainerState, error)
}

// Options sind die Abhängigkeiten des Movers.
type Options struct {
	// SourceDir enthält die Volumes von Wings (Standard /var/lib/pelican/volumes).
	SourceDir string
	// FallbackSourceDirs werden durchsucht, wenn der Server unter SourceDir fehlt, z. B. die Volumes
	// von Pterodactyl (/var/lib/pterodactyl/volumes). Der gefundene Ordner gilt bis zum Ende des Umzugs.
	FallbackSourceDirs []string
	// StateDir nimmt die Fortschrittsdateien auf.
	StateDir   string
	Lookup     func(uuid string) (Target, error)
	Containers ContainerInspector
	// UID/GID gehören die Dateien nach dem Import (Container-Nutzer der Node).
	UID, GID int
	Logger   *slog.Logger
	Now      func() time.Time
}

// Status beschreibt den Umzug eines Servers.
type Status struct {
	State      string     `json:"state"`
	Direction  *string    `json:"direction"`
	Method     *string    `json:"method"`
	BytesTotal int64      `json:"bytesTotal"`
	BytesDone  int64      `json:"bytesDone"`
	Error      *string    `json:"error"`
	Source     Source     `json:"source"`
	UpdatedAt  *time.Time `json:"updatedAt"`
}

// Source beschreibt den Server auf der Pelican-Seite.
type Source struct {
	Path      string `json:"path"`
	Exists    bool   `json:"exists"`
	Container string `json:"container"`
}

type record struct {
	State string `json:"state"`
	// SourceDir ist der Volume-Ordner von Wings, aus dem der Server kam (leer: SourceDir der Optionen).
	SourceDir string    `json:"sourceDir,omitempty"`
	Direction string    `json:"direction"`
	Phase     string    `json:"phase,omitempty"`
	Method    string    `json:"method,omitempty"`
	OwnerUID  int       `json:"ownerUid"`
	OwnerGID  int       `json:"ownerGid"`
	Error     string    `json:"error,omitempty"`
	UpdatedAt time.Time `json:"updatedAt"`
}

type job struct {
	total atomic.Int64
	done  atomic.Int64
}

// Mover führt Umzüge aus; je Server läuft höchstens einer.
type Mover struct {
	opts Options

	// rename ist os.Rename; Tests simulieren damit verschiedene Dateisysteme.
	rename func(from, to string) error

	mu     sync.Mutex
	active map[string]*job
	wg     sync.WaitGroup
}

// New legt das Zustandsverzeichnis an und markiert Umzüge, die ein Neustart unterbrochen hat, als
// fehlgeschlagen. Sie lassen sich mit derselben Aktion fortsetzen.
func New(opts Options) (*Mover, error) {
	if opts.Logger == nil {
		opts.Logger = slog.New(slog.DiscardHandler)
	}
	if opts.Now == nil {
		opts.Now = time.Now
	}
	if err := os.MkdirAll(opts.StateDir, 0o700); err != nil {
		return nil, fmt.Errorf("Verzeichnis %s nicht anlegbar: %w", opts.StateDir, err)
	}
	m := &Mover{opts: opts, rename: os.Rename, active: map[string]*job{}}
	entries, err := os.ReadDir(opts.StateDir)
	if err != nil {
		return nil, err
	}
	for _, entry := range entries {
		uuid, ok := cutJSON(entry.Name())
		if !ok {
			continue
		}
		rec, err := m.load(uuid)
		if err != nil || rec == nil {
			continue
		}
		if rec.State == StateMoving || rec.State == StateReverting {
			opts.Logger.Warn("Unterbrochenen Umzug gefunden", "server", uuid, "direction", rec.Direction, "phase", rec.Phase)
			if err := m.recover(uuid, rec); err != nil {
				return nil, err
			}
		}
	}
	return m, nil
}

func cutJSON(name string) (string, bool) {
	uuid, found := strings.CutSuffix(name, ".json")
	return uuid, found && uuidPattern.MatchString(uuid)
}

// recover setzt einen unterbrochenen Lauf auf einen sicheren Stand. In der Phase move ist das
// Original vollständig; eine halbe Kopie im Ziel wird gelöscht, damit ein neuer Versuch mit leerem
// Ziel beginnt. Spätere Phasen setzt die nächste Aktion fort.
func (m *Mover) recover(uuid string, rec *record) error {
	rec.State = StateFailed
	rec.Error = "Der Daemon wurde während des Umzugs beendet. Starte die Aktion erneut, um fortzusetzen."
	if rec.Phase == phaseMove || rec.Phase == "" {
		target, err := m.opts.Lookup(uuid)
		if err != nil {
			return m.save(uuid, rec)
		}
		_, to := m.paths(uuid, rec.Direction, target)
		if rec.Method == MethodCopy {
			if err := os.RemoveAll(to); err != nil {
				return fmt.Errorf("Unvollständige Kopie %s nicht gelöscht: %w", to, err)
			}
		}
		rec.Phase = phaseMove
		if rec.Direction == DirectionRevert {
			rec.State = StateImported
			rec.Direction = DirectionImport
			rec.Phase = ""
		}
	}
	return m.save(uuid, rec)
}

// Wait wartet auf laufende Umzüge (Herunterfahren).
func (m *Mover) Wait() { m.wg.Wait() }

// sourcePath ist der Ordner des Servers bei Wings: aus dem Umzugseintrag, sonst der erste
// Volume-Ordner, der ihn enthält.
func (m *Mover) sourcePath(uuid string) string {
	if rec, err := m.load(uuid); err == nil && rec != nil && rec.SourceDir != "" {
		return filepath.Join(rec.SourceDir, uuid)
	}
	return filepath.Join(m.sourceDirFor(uuid), uuid)
}

func (m *Mover) sourceDirFor(uuid string) string {
	for _, dir := range append([]string{m.opts.SourceDir}, m.opts.FallbackSourceDirs...) {
		if info, err := os.Lstat(filepath.Join(dir, uuid)); err == nil && info.IsDir() {
			return dir
		}
	}
	return m.opts.SourceDir
}
func (m *Mover) statePath(uuid string) string {
	return filepath.Join(m.opts.StateDir, uuid+".json")
}

func (m *Mover) load(uuid string) (*record, error) {
	data, err := os.ReadFile(m.statePath(uuid))
	if errors.Is(err, fs.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	var rec record
	if err := json.Unmarshal(data, &rec); err != nil {
		return nil, fmt.Errorf("Fortschritt von %s nicht lesbar: %w", uuid, err)
	}
	return &rec, nil
}

func (m *Mover) save(uuid string, rec *record) error {
	rec.UpdatedAt = m.opts.Now().UTC()
	data, err := json.Marshal(rec)
	if err != nil {
		return err
	}
	tmp := m.statePath(uuid) + ".tmp"
	if err := os.WriteFile(tmp, data, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, m.statePath(uuid))
}

func (m *Mover) remove(uuid string) error {
	err := os.Remove(m.statePath(uuid))
	if errors.Is(err, fs.ErrNotExist) {
		return nil
	}
	return err
}

// Status liefert den Stand für einen Server; ohne Eintrag ist er "none".
func (m *Mover) Status(ctx context.Context, uuid string) (Status, error) {
	if _, err := m.opts.Lookup(uuid); err != nil {
		return Status{}, err
	}
	rec, err := m.load(uuid)
	if err != nil {
		return Status{}, err
	}
	status := Status{State: StateNone, Source: m.source(ctx, uuid)}
	if rec != nil {
		status.State = rec.State
		direction := rec.Direction
		status.Direction = &direction
		if rec.Method != "" {
			method := rec.Method
			status.Method = &method
		}
		if rec.Error != "" {
			message := rec.Error
			status.Error = &message
		}
		updated := rec.UpdatedAt
		status.UpdatedAt = &updated
	}
	m.mu.Lock()
	if active, ok := m.active[uuid]; ok {
		status.BytesTotal = active.total.Load()
		status.BytesDone = active.done.Load()
	}
	m.mu.Unlock()
	return status, nil
}

func (m *Mover) source(ctx context.Context, uuid string) Source {
	source := Source{Path: m.sourcePath(uuid), Container: ContainerUnknown}
	if info, err := os.Lstat(source.Path); err == nil && info.IsDir() {
		source.Exists = true
	}
	if m.opts.Containers != nil {
		inspectCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
		defer cancel()
		if state, err := m.opts.Containers.InspectContainer(inspectCtx, uuid); err == nil {
			switch {
			case !state.Exists:
				source.Container = ContainerMissing
			case state.Running:
				source.Container = ContainerRunning
			default:
				source.Container = ContainerStopped
			}
		}
	}
	return source
}

// Start beginnt einen Umzug in die angegebene Richtung oder setzt einen fehlgeschlagenen fort. Die
// Vorbedingungen werden sofort geprüft; die Arbeit läuft im Hintergrund.
func (m *Mover) Start(ctx context.Context, uuid, direction string) (Status, error) {
	if direction != DirectionImport && direction != DirectionRevert {
		return Status{}, ErrInvalidState
	}
	target, err := m.opts.Lookup(uuid)
	if err != nil {
		return Status{}, err
	}
	m.mu.Lock()
	if _, busy := m.active[uuid]; busy {
		m.mu.Unlock()
		return Status{}, ErrBusy
	}
	current := &job{}
	m.active[uuid] = current
	m.mu.Unlock()
	release := func() {
		m.mu.Lock()
		delete(m.active, uuid)
		m.mu.Unlock()
	}

	rec, err := m.prepare(ctx, uuid, direction, target)
	if err != nil {
		release()
		return Status{}, err
	}
	if err := target.BeginImport(); err != nil {
		release()
		return Status{}, err
	}
	if rec.Direction == DirectionImport {
		rec.State = StateMoving
	} else {
		rec.State = StateReverting
	}
	rec.Error = ""
	if err := m.save(uuid, rec); err != nil {
		target.EndImport()
		release()
		return Status{}, err
	}
	m.wg.Go(func() {
		defer release()
		defer target.EndImport()
		m.run(uuid, rec, target, current)
	})
	return m.Status(ctx, uuid)
}

// prepare prüft die Vorbedingungen und liefert den Eintrag, mit dem der Lauf beginnt.
func (m *Mover) prepare(ctx context.Context, uuid, direction string, target Target) (*record, error) {
	rec, err := m.load(uuid)
	if err != nil {
		return nil, err
	}
	// Fortsetzen eines abgebrochenen Laufs in dieselbe Richtung
	if rec != nil && rec.State == StateFailed && rec.Direction == direction {
		if rec.Phase == "" {
			rec.Phase = phaseMove
		}
		if rec.Phase == phaseMove {
			if err := m.checkMoveStart(ctx, uuid, direction, target); err != nil {
				return nil, err
			}
		}
		return rec, nil
	}
	switch direction {
	case DirectionImport:
		if rec != nil {
			return nil, ErrInvalidState
		}
		if err := m.checkMoveStart(ctx, uuid, direction, target); err != nil {
			return nil, err
		}
		info, err := os.Lstat(m.sourcePath(uuid))
		if err != nil {
			return nil, err
		}
		uid, gid := ownerOf(info)
		return &record{
			Direction: DirectionImport,
			Phase:     phaseMove,
			SourceDir: m.sourceDirFor(uuid),
			OwnerUID:  uid,
			OwnerGID:  gid,
		}, nil
	default:
		if rec == nil || rec.State != StateImported {
			return nil, ErrInvalidState
		}
		if err := m.checkMoveStart(ctx, uuid, direction, target); err != nil {
			return nil, err
		}
		return &record{
			Direction: DirectionRevert,
			Phase:     phaseMove,
			SourceDir: rec.SourceDir,
			OwnerUID:  rec.OwnerUID,
			OwnerGID:  rec.OwnerGID,
		}, nil
	}
}

// checkMoveStart prüft Quelle und Ziel eines Umzugs: Die Quelle ist ein Ordner, Pelican lässt den
// Server nicht laufen und das Ziel ist leer oder fehlt.
func (m *Mover) checkMoveStart(ctx context.Context, uuid, direction string, target Target) error {
	from, to := m.paths(uuid, direction, target)
	info, err := os.Lstat(from)
	if errors.Is(err, fs.ErrNotExist) {
		if direction == DirectionImport {
			return ErrSourceMissing
		}
		return ErrInvalidState
	}
	if err != nil {
		return err
	}
	if !info.IsDir() {
		return ErrSourceInvalid
	}
	if source := m.source(ctx, uuid); source.Container == ContainerRunning {
		return ErrPelicanRunning
	}
	empty, err := emptyOrMissing(to)
	if err != nil {
		return err
	}
	if !empty {
		return ErrTargetNotEmpty
	}
	return nil
}

func (m *Mover) paths(uuid, direction string, target Target) (from, to string) {
	if direction == DirectionImport {
		return m.sourcePath(uuid), target.VolumePath()
	}
	return target.VolumePath(), m.sourcePath(uuid)
}

func emptyOrMissing(dir string) (bool, error) {
	info, err := os.Lstat(dir)
	if errors.Is(err, fs.ErrNotExist) {
		return true, nil
	}
	if err != nil {
		return false, err
	}
	if !info.IsDir() {
		return false, nil
	}
	f, err := os.Open(dir)
	if err != nil {
		return false, err
	}
	defer f.Close()
	_, err = f.Readdirnames(1)
	if errors.Is(err, io.EOF) {
		return true, nil
	}
	return false, err
}

func (m *Mover) run(uuid string, rec *record, target Target, current *job) {
	logger := m.opts.Logger.With("server", uuid, "direction", rec.Direction)
	from, to := m.paths(uuid, rec.Direction, target)
	uid, gid := m.opts.UID, m.opts.GID
	if rec.Direction == DirectionRevert {
		uid, gid = rec.OwnerUID, rec.OwnerGID
	}
	fail := func(step string, err error) {
		logger.Error("Umzug fehlgeschlagen", "phase", rec.Phase, "error", err)
		rec.State = StateFailed
		rec.Error = fmt.Sprintf("%s: %v", step, err)
		if rec.Direction == DirectionRevert && rec.Phase == phaseMove {
			// Nichts hat die Node verlassen: Der Server bleibt importiert, der Fehler wird angezeigt
			rec.State = StateImported
			rec.Direction = DirectionImport
			rec.Phase = ""
		}
		if saveErr := m.save(uuid, rec); saveErr != nil {
			logger.Error("Fortschritt nicht gespeichert", "error", saveErr)
		}
	}
	advance := func(phase string) bool {
		rec.Phase = phase
		if err := m.save(uuid, rec); err != nil {
			fail("Fortschritt nicht gespeichert", err)
			return false
		}
		return true
	}

	if rec.Phase == phaseMove {
		logger.Info("Umzug beginnt", "from", from, "to", to)
		// Das Ziel ist leer oder fehlt (geprüft); rename ersetzt keinen vorhandenen Ordner
		if err := os.Remove(to); err != nil && !errors.Is(err, fs.ErrNotExist) {
			fail("Leeres Zielverzeichnis nicht entfernt", err)
			return
		}
		if err := os.MkdirAll(filepath.Dir(to), 0o755); err != nil {
			fail("Elternverzeichnis nicht anlegbar", err)
			return
		}
		err := m.rename(from, to)
		switch {
		case err == nil:
			rec.Method = MethodRename
			if !advance(phaseChown) {
				return
			}
		case errors.Is(err, syscall.EXDEV):
			rec.Method = MethodCopy
			if !advance(phaseMove) {
				return
			}
			logger.Info("Verzeichnisse liegen auf verschiedenen Dateisystemen, kopiere")
			total, sizeErr := treeSize(from)
			if sizeErr != nil {
				fail("Größe nicht ermittelt", sizeErr)
				return
			}
			current.total.Store(total)
			if err := copyTree(from, to, func(n int64) { current.done.Add(n) }); err != nil {
				if removeErr := os.RemoveAll(to); removeErr != nil {
					logger.Error("Unvollständige Kopie nicht gelöscht", "error", removeErr)
				}
				fail("Kopieren fehlgeschlagen", err)
				return
			}
			if !advance(phaseRemove) {
				return
			}
		default:
			fail("Verschieben fehlgeschlagen", err)
			return
		}
	}
	if rec.Phase == phaseRemove {
		if err := os.RemoveAll(from); err != nil {
			fail("Original nicht vollständig gelöscht", err)
			return
		}
		if !advance(phaseChown) {
			return
		}
	}
	if rec.Phase == phaseChown {
		if err := chownTree(to, uid, gid); err != nil {
			fail("Besitzrechte nicht gesetzt", err)
			return
		}
	}

	if rec.Direction == DirectionRevert {
		if err := m.remove(uuid); err != nil {
			fail("Fortschritt nicht gelöscht", err)
			return
		}
		logger.Info("Dateien an Pelican zurückgegeben", "method", rec.Method)
		return
	}
	rec.State = StateImported
	rec.Phase = ""
	rec.Error = ""
	if err := m.save(uuid, rec); err != nil {
		logger.Error("Fortschritt nicht gespeichert", "error", err)
		return
	}
	logger.Info("Dateien übernommen", "method", rec.Method)
}

// Forget schließt den Import eines Servers ab: Danach ist kein Rückweg zu Pelican mehr möglich.
func (m *Mover) Forget(uuid string) error {
	if _, err := m.opts.Lookup(uuid); err != nil {
		return err
	}
	m.mu.Lock()
	_, busy := m.active[uuid]
	m.mu.Unlock()
	if busy {
		return ErrBusy
	}
	rec, err := m.load(uuid)
	if err != nil {
		return err
	}
	if rec == nil {
		return nil
	}
	if rec.State != StateImported {
		return ErrInvalidState
	}
	return m.remove(uuid)
}

// Delete entfernt den Eintrag eines gelöschten Servers (ohne Prüfung des Zustands).
func (m *Mover) Delete(uuid string) error {
	if !uuidPattern.MatchString(uuid) {
		return nil
	}
	return m.remove(uuid)
}
