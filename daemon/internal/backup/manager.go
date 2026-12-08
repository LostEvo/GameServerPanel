package backup

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"hash"
	"io"
	"log/slog"
	"sync"
	"sync/atomic"
	"time"

	"github.com/lostevo/gameserverpanel/daemon/internal/files"
	"github.com/lostevo/gameserverpanel/daemon/internal/server"
)

// Arten von Aufträgen
const (
	KindCreate  = "create"
	KindRestore = "restore"
)

// reportAttempts: so oft wird ein Ergebnis an das Panel gemeldet, bevor es nur noch protokolliert wird.
const reportAttempts = 5

var (
	// ErrBusy: Für den Server läuft schon ein Backup-Auftrag.
	ErrBusy = errors.New("Für den Server läuft schon ein Backup-Auftrag.")
	// ErrMismatch: Das Panel ordnet das Backup einem anderen Server zu.
	ErrMismatch = errors.New("Das Backup gehört nicht zu diesem Server.")
	// ErrRestoreRunning: Das Backup wird gerade zurückgespielt und kann nicht gelöscht werden.
	ErrRestoreRunning = errors.New("Das Backup wird gerade zurückgespielt.")
)

// Details liefert das Panel zu einem Backup.
type Details struct {
	UUID   string   `json:"uuid"`
	Server string   `json:"server"`
	Ignore []string `json:"ignore"`
	// Checksum ist nach dem Anlegen bekannt ("sha256:<hex>") und wird beim Zurückspielen geprüft.
	Checksum string `json:"checksum"`
	Target   Target `json:"target"`
}

// Result meldet der Daemon nach dem Anlegen.
type Result struct {
	Successful bool   `json:"successful"`
	Checksum   string `json:"checksum,omitempty"`
	Bytes      int64  `json:"bytes"`
	Error      string `json:"error,omitempty"`
	// Params enthält erneuerte Optionen des Ziels (OAuth-Tokens), die das Panel speichern soll.
	Params map[string]string `json:"params,omitempty"`
}

// RestoreResult meldet der Daemon nach dem Zurückspielen.
type RestoreResult struct {
	Successful bool              `json:"successful"`
	Error      string            `json:"error,omitempty"`
	Skipped    int               `json:"skipped"`
	Params     map[string]string `json:"params,omitempty"`
}

// Panel ist der Teil des Panel-Clients, den Backups brauchen.
type Panel interface {
	BackupDetails(ctx context.Context, uuid string) (Details, error)
	ReportBackup(ctx context.Context, uuid string, result Result) error
	ReportRestore(ctx context.Context, uuid string, result RestoreResult) error
	ReportBackupTarget(ctx context.Context, uuid string, params map[string]string) error
}

// Servers liefert die Server dieser Node.
type Servers interface {
	Get(uuid string) (*server.Server, error)
}

// Options sind die Abhängigkeiten des Managers.
type Options struct {
	Panel   Panel
	Servers Servers
	// LocalDir enthält lokale Backups (<uuid>.tar.gz).
	LocalDir string
	Logger   *slog.Logger
	// RetryDelay ist die Wartezeit zwischen Meldeversuchen (Tests verkürzen sie).
	RetryDelay time.Duration
}

// Manager führt Backup-Aufträge aus; je Server läuft höchstens einer.
type Manager struct {
	opts   Options
	ctx    context.Context
	cancel context.CancelFunc
	wg     sync.WaitGroup

	mu   sync.Mutex
	jobs map[string]*job // Schlüssel: Server-UUID
}

type job struct {
	backup    string
	server    string
	kind      string
	startedAt time.Time
	done      atomic.Int64
	total     atomic.Int64
	cancel    context.CancelFunc
	finished  chan struct{}
}

func (j *job) SetTotal(total int64) { j.total.Store(total) }
func (j *job) Add(delta int64)      { j.done.Add(delta) }

// JobStatus beschreibt einen laufenden Auftrag.
type JobStatus struct {
	Backup    string    `json:"backup"`
	Kind      string    `json:"kind"`
	Done      int64     `json:"done"`
	Total     int64     `json:"total"`
	StartedAt time.Time `json:"startedAt"`
}

// New erzeugt den Manager.
func New(opts Options) *Manager {
	if opts.Logger == nil {
		opts.Logger = slog.Default()
	}
	if opts.RetryDelay == 0 {
		opts.RetryDelay = 5 * time.Second
	}
	ctx, cancel := context.WithCancel(context.Background())
	return &Manager{opts: opts, ctx: ctx, cancel: cancel, jobs: map[string]*job{}}
}

// Shutdown bricht laufende Aufträge ab und wartet auf sie.
func (m *Manager) Shutdown() {
	m.cancel()
	m.wg.Wait()
}

// Jobs liefert den laufenden Auftrag eines Servers (höchstens einen).
func (m *Manager) Jobs(serverUUID string) []JobStatus {
	m.mu.Lock()
	defer m.mu.Unlock()
	current, ok := m.jobs[serverUUID]
	if !ok {
		return []JobStatus{}
	}
	return []JobStatus{{
		Backup:    current.backup,
		Kind:      current.kind,
		Done:      current.done.Load(),
		Total:     current.total.Load(),
		StartedAt: current.startedAt,
	}}
}

func objectName(backupUUID string) string { return backupUUID + ".tar.gz" }

// details lädt das Backup beim Panel und prüft, dass es zu diesem Server gehört.
func (m *Manager) details(ctx context.Context, serverUUID, backupUUID string) (Details, error) {
	details, err := m.opts.Panel.BackupDetails(ctx, backupUUID)
	if err != nil {
		return Details{}, err
	}
	if details.Server != serverUUID || details.UUID != backupUUID {
		return Details{}, ErrMismatch
	}
	return details, nil
}

// reserve trägt einen Auftrag ein; scheitert, wenn für den Server schon einer läuft.
func (m *Manager) reserve(serverUUID, backupUUID, kind string) (*job, context.Context, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if _, busy := m.jobs[serverUUID]; busy {
		return nil, nil, ErrBusy
	}
	ctx, cancel := context.WithCancel(m.ctx)
	current := &job{
		backup: backupUUID, server: serverUUID, kind: kind, startedAt: time.Now().UTC(),
		cancel: cancel, finished: make(chan struct{}),
	}
	m.jobs[serverUUID] = current
	return current, ctx, nil
}

func (m *Manager) release(current *job) {
	m.mu.Lock()
	if m.jobs[current.server] == current {
		delete(m.jobs, current.server)
	}
	m.mu.Unlock()
	current.cancel()
	close(current.finished)
}

// Create startet ein Backup im Hintergrund; das Ergebnis geht per ReportBackup an das Panel.
func (m *Manager) Create(ctx context.Context, serverUUID, backupUUID string) error {
	instance, err := m.opts.Servers.Get(serverUUID)
	if err != nil {
		return err
	}
	if instance.Restoring() {
		return server.ErrRestoring
	}
	if instance.Importing() {
		return server.ErrImporting
	}
	if instance.Transferring() {
		return server.ErrTransferring
	}
	details, err := m.details(ctx, serverUUID, backupUUID)
	if err != nil {
		return err
	}
	store, err := Open(ctx, details.Target, m.opts.LocalDir)
	if err != nil {
		return err
	}
	current, jobCtx, err := m.reserve(serverUUID, backupUUID, KindCreate)
	if err != nil {
		return err
	}
	current.total.Store(instance.Snapshot().DiskBytes)
	m.wg.Add(1)
	go func() {
		defer m.wg.Done()
		result := m.runCreate(jobCtx, instance.Files(), store, details, current)
		m.release(current)
		m.report(backupUUID, "Backup", func(ctx context.Context) error {
			return m.opts.Panel.ReportBackup(ctx, backupUUID, result)
		})
	}()
	return nil
}

func (m *Manager) runCreate(ctx context.Context, volume *files.Filesystem, store Store, details Details, current *job) Result {
	reader, writer := io.Pipe()
	hasher := sha256.New()
	packed := make(chan error, 1)
	go func() {
		_, err := volume.WriteBackup(ctx, io.MultiWriter(writer, hasher), details.Ignore, current)
		writer.CloseWithError(err)
		packed <- err
	}()
	size, putErr := store.Put(ctx, objectName(details.UUID), reader)
	// Bricht das Ablegen ab, muss das Packen ebenfalls enden
	reader.CloseWithError(errors.Join(putErr, io.ErrClosedPipe))
	packErr := <-packed
	err := putErr
	if packErr != nil && !errors.Is(packErr, io.ErrClosedPipe) {
		err = packErr
	}
	params := store.Changed()
	if err != nil {
		m.opts.Logger.Warn("Backup fehlgeschlagen", "server", details.Server, "backup", details.UUID, "error", err)
		// Halbe Backups beim Ziel entfernen
		cleanup, cancel := context.WithTimeout(context.Background(), time.Minute)
		_ = store.Delete(cleanup, objectName(details.UUID))
		cancel()
		return Result{Successful: false, Error: errorMessage(err), Params: params}
	}
	return Result{Successful: true, Checksum: checksum(hasher), Bytes: size, Params: params}
}

// Restore spielt ein Backup zurück. Der Server muss offline sein und ist bis zum Ende gesperrt.
func (m *Manager) Restore(ctx context.Context, serverUUID, backupUUID string, truncate bool) error {
	instance, err := m.opts.Servers.Get(serverUUID)
	if err != nil {
		return err
	}
	details, err := m.details(ctx, serverUUID, backupUUID)
	if err != nil {
		return err
	}
	store, err := Open(ctx, details.Target, m.opts.LocalDir)
	if err != nil {
		return err
	}
	current, jobCtx, err := m.reserve(serverUUID, backupUUID, KindRestore)
	if err != nil {
		return err
	}
	if err := instance.BeginRestore(); err != nil {
		m.release(current)
		return err
	}
	m.wg.Add(1)
	go func() {
		defer m.wg.Done()
		result := m.runRestore(jobCtx, instance.Files(), store, details, current, truncate)
		instance.EndRestore()
		m.release(current)
		m.report(backupUUID, "Wiederherstellung", func(ctx context.Context) error {
			return m.opts.Panel.ReportRestore(ctx, backupUUID, result)
		})
	}()
	return nil
}

func (m *Manager) runRestore(ctx context.Context, volume *files.Filesystem, store Store, details Details, current *job, truncate bool) RestoreResult {
	content, size, err := store.Open(ctx, objectName(details.UUID))
	if err != nil {
		return RestoreResult{Successful: false, Error: errorMessage(err), Params: store.Changed()}
	}
	defer content.Close()
	if size > 0 {
		current.total.Store(size)
	}
	hasher := sha256.New()
	result, err := volume.RestoreBackup(ctx, io.TeeReader(content, hasher), truncate, current)
	params := store.Changed()
	if err != nil {
		m.opts.Logger.Warn("Wiederherstellung fehlgeschlagen", "server", details.Server, "backup", details.UUID, "error", err)
		return RestoreResult{Successful: false, Error: errorMessage(err), Params: params}
	}
	// Den Rest des Datenstroms (Ende des gzip-Rahmens) für die Prüfsumme lesen
	_, _ = io.Copy(hasher, content)
	if details.Checksum != "" && details.Checksum != checksum(hasher) {
		return RestoreResult{Successful: false, Error: "Die Prüfsumme des Backups stimmt nicht.", Skipped: result.Skipped, Params: params}
	}
	return RestoreResult{Successful: true, Skipped: result.Skipped, Params: params}
}

// Delete entfernt ein Backup beim Ziel. Ein laufendes Anlegen desselben Backups wird abgebrochen.
func (m *Manager) Delete(ctx context.Context, serverUUID, backupUUID string) error {
	m.mu.Lock()
	current, ok := m.jobs[serverUUID]
	m.mu.Unlock()
	if ok && current.backup == backupUUID {
		if current.kind == KindRestore {
			return ErrRestoreRunning
		}
		current.cancel()
		select {
		case <-current.finished:
		case <-ctx.Done():
			return ctx.Err()
		}
	}
	details, err := m.details(ctx, serverUUID, backupUUID)
	if err != nil {
		return err
	}
	store, err := Open(ctx, details.Target, m.opts.LocalDir)
	if err != nil {
		return err
	}
	err = store.Delete(ctx, objectName(backupUUID))
	m.reportParams(backupUUID, store)
	return err
}

// Download öffnet ein Backup zum Herunterladen; size ist −1, wenn das Ziel sie nicht kennt.
func (m *Manager) Download(ctx context.Context, serverUUID, backupUUID string) (io.ReadCloser, int64, error) {
	details, err := m.details(ctx, serverUUID, backupUUID)
	if err != nil {
		return nil, 0, err
	}
	store, err := Open(ctx, details.Target, m.opts.LocalDir)
	if err != nil {
		return nil, 0, err
	}
	content, size, err := store.Open(ctx, objectName(backupUUID))
	m.reportParams(backupUUID, store)
	return content, size, err
}

// reportParams meldet erneuerte Tokens, damit das Panel beim nächsten Mal die gültigen schickt.
func (m *Manager) reportParams(backupUUID string, store Store) {
	params := store.Changed()
	if len(params) == 0 {
		return
	}
	m.wg.Add(1)
	go func() {
		defer m.wg.Done()
		m.report(backupUUID, "Zugangsdaten", func(ctx context.Context) error {
			return m.opts.Panel.ReportBackupTarget(ctx, backupUUID, params)
		})
	}()
}

// report meldet ein Ergebnis mit Wiederholungen; das Panel muss davon erfahren, auch wenn es kurz weg ist.
func (m *Manager) report(backupUUID, what string, send func(ctx context.Context) error) {
	for attempt := 1; ; attempt++ {
		ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
		err := send(ctx)
		cancel()
		if err == nil {
			return
		}
		m.opts.Logger.Warn(what+" konnte nicht an das Panel gemeldet werden", "backup", backupUUID, "attempt", attempt, "error", err)
		if attempt >= reportAttempts {
			return
		}
		select {
		case <-time.After(m.opts.RetryDelay * time.Duration(attempt)):
		case <-m.ctx.Done():
			// Der Daemon wird beendet; das Panel erkennt den fehlenden Abschluss selbst
			return
		}
	}
}

func checksum(h hash.Hash) string { return "sha256:" + hex.EncodeToString(h.Sum(nil)) }

// errorMessage kürzt Fehlermeldungen für das Panel.
func errorMessage(err error) string {
	var fileErr *files.Error
	if errors.As(err, &fileErr) {
		return fileErr.Message
	}
	if errors.Is(err, context.Canceled) {
		return "Abgebrochen."
	}
	message := fmt.Sprint(err)
	if len(message) > 500 {
		message = message[:500]
	}
	return message
}
