// Package transfer überträgt einen Server von dieser Node auf eine andere oder nimmt ihn von dort an.
//
// Ablauf (gesteuert vom Panel):
//
//  1. Ziel: POST /api/transfers mit der Konfiguration legt den Server leer und gesperrt an (Prepare).
//  2. Quelle: POST /api/servers/{uuid}/transfer mit Adresse und Einmal-Token des Ziels (Send). Die Quelle
//     stoppt den Server, packt das Volume als tar.gz und schickt es samt lokaler Backups als multipart an
//     das Ziel, jeweils gefolgt von der SHA-256-Prüfsumme.
//  3. Ziel: entpackt, prüft die Prüfsummen (Receive) und meldet das Ergebnis an das Panel. Die Quelle meldet
//     nur Fehler, die beim Ziel nicht ankommen (Verbindung, Packen).
//  4. Panel: Bei Erfolg wechselt der Server die Node und das Panel löscht ihn auf der Quelle, bei einem
//     Fehler auf dem Ziel. Release räumt vorher Backups und Zustand des Transfers auf.
//
// Der Zustand steht in <transfers>/<uuid>.json und übersteht Neustarts. Ein Server bleibt auf der Quelle
// nach dem Senden gesperrt, bis das Panel ihn löscht oder den Transfer abbricht, damit er nie auf zwei
// Nodes gleichzeitig läuft.
package transfer

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"hash"
	"io"
	"io/fs"
	"log/slog"
	"mime/multipart"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/lostevo/gameserverpanel/daemon/internal/files"
	"github.com/lostevo/gameserverpanel/daemon/internal/server"
)

// Richtungen eines Transfers aus Sicht dieser Node.
const (
	DirectionIncoming = "incoming"
	DirectionOutgoing = "outgoing"
)

// Zustände (daemonTransferStatusSchema in packages/shared).
const (
	StateNone = "none"
	// Quelle
	StateSending = "sending"
	StateSent    = "sent"
	// Ziel
	StatePrepared  = "prepared"
	StateReceiving = "receiving"
	StateFailed    = "failed"
)

// Namen der Teile im multipart-Datenstrom.
const (
	partArchive         = "archive"
	partArchiveChecksum = "archive-checksum"
	partBackup          = "backup:"
	partBackupChecksum  = "backup-checksum:"
)

// TotalHeader nennt dem Ziel die erwartete Datenmenge (nur für die Fortschrittsanzeige).
const TotalHeader = "X-Transfer-Total"

// reportAttempts: so oft wird ein Ergebnis an das Panel gemeldet, bevor es nur noch protokolliert wird.
const reportAttempts = 8

var uuidPattern = regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`)

// Fehler mit Code für die API.
var (
	ErrBusy           = &server.Error{Code: "transfer_running", Status: http.StatusConflict, Message: "Für diesen Server läuft bereits ein Transfer."}
	ErrServerExists   = &server.Error{Code: "transfer_server_exists", Status: http.StatusConflict, Message: "Der Server existiert auf dieser Node bereits."}
	ErrTargetNotEmpty = &server.Error{Code: "transfer_target_not_empty", Status: http.StatusConflict, Message: "Das Zielverzeichnis auf dieser Node enthält bereits Dateien."}
	ErrInvalidState   = &server.Error{Code: "transfer_invalid_state", Status: http.StatusConflict, Message: "Diese Aktion passt nicht zum aktuellen Stand des Transfers."}
	ErrInvalidRequest = &server.Error{Code: "invalid_body", Status: http.StatusBadRequest, Message: "Adresse, Token oder Backups des Transfers sind ungültig."}
)

// failed ist ein Fehler beim Empfangen; die Nachricht geht an Quelle und Panel.
func failed(message string) *server.Error {
	return &server.Error{Code: "transfer_failed", Status: http.StatusUnprocessableEntity, Message: message}
}

// Result meldet eine Node an das Panel.
type Result struct {
	Successful bool   `json:"successful"`
	Error      string `json:"error,omitempty"`
}

// Panel nimmt Ergebnisse entgegen (POST /api/remote/servers/{uuid}/transfer).
type Panel interface {
	ReportTransfer(ctx context.Context, uuid string, result Result) error
}

// Servers sind die Server dieser Node (server.Manager).
type Servers interface {
	Get(uuid string) (*server.Server, error)
	Put(cfg server.Config) (bool, error)
}

// Options sind die Abhängigkeiten des Managers.
type Options struct {
	Panel   Panel
	Servers Servers
	// StateDir enthält <uuid>.json je laufendem Transfer.
	StateDir string
	// BackupsDir enthält die lokalen Backups (<uuid>.tar.gz) wie beim Backup-Manager.
	BackupsDir string
	// VolumesDir enthält die Server-Verzeichnisse; das Ziel muss leer sein.
	VolumesDir string
	// HTTPClient schickt die Daten an das Ziel (Tests setzen einen eigenen).
	HTTPClient *http.Client
	Logger     *slog.Logger
	// RetryDelay ist die Wartezeit zwischen Meldeversuchen (Tests verkürzen sie).
	RetryDelay time.Duration
}

// record ist der gespeicherte Zustand eines Transfers.
type record struct {
	Direction string    `json:"direction"`
	State     string    `json:"state"`
	Backups   []string  `json:"backups"`
	Error     string    `json:"error,omitempty"`
	StartedAt time.Time `json:"startedAt"`
}

type entry struct {
	record
	done     atomic.Int64
	total    atomic.Int64
	cancel   context.CancelFunc
	finished chan struct{}
}

func (e *entry) SetTotal(total int64) {
	if total > 0 {
		e.total.Store(total)
	}
}
func (e *entry) Add(delta int64) { e.done.Add(delta) }

// Status beschreibt den Transfer eines Servers (GET /api/servers/{uuid}/transfer).
type Status struct {
	Direction string     `json:"direction,omitempty"`
	State     string     `json:"state"`
	Done      int64      `json:"done"`
	Total     int64      `json:"total"`
	Error     string     `json:"error,omitempty"`
	StartedAt *time.Time `json:"startedAt"`
}

// Manager führt Transfers aus; je Server höchstens einen.
type Manager struct {
	opts   Options
	ctx    context.Context
	cancel context.CancelFunc
	wg     sync.WaitGroup

	mu      sync.Mutex
	entries map[string]*entry
}

// New erzeugt den Manager und legt das Zustandsverzeichnis an.
func New(opts Options) (*Manager, error) {
	if opts.Logger == nil {
		opts.Logger = slog.Default()
	}
	if opts.RetryDelay == 0 {
		opts.RetryDelay = 5 * time.Second
	}
	if opts.HTTPClient == nil {
		transport := http.DefaultTransport.(*http.Transport).Clone()
		// Das Ziel antwortet erst, wenn alles entpackt ist; der letzte Teil ist aber klein.
		transport.ResponseHeaderTimeout = 10 * time.Minute
		opts.HTTPClient = &http.Client{
			Transport: transport,
			// Weiterleitungen würden den Datenstrom nicht wiederholen können
			CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
		}
	}
	for _, dir := range []string{opts.StateDir, opts.BackupsDir} {
		if err := os.MkdirAll(dir, 0o700); err != nil {
			return nil, err
		}
	}
	ctx, cancel := context.WithCancel(context.Background())
	return &Manager{opts: opts, ctx: ctx, cancel: cancel, entries: map[string]*entry{}}, nil
}

// Shutdown bricht laufende Transfers ab und wartet auf sie. Ein abgebrochenes Senden meldet die Quelle
// nicht mehr; das Ziel bemerkt den abgerissenen Datenstrom und meldet den Fehler.
func (m *Manager) Shutdown() {
	m.cancel()
	m.wg.Wait()
}

func (m *Manager) stateFile(uuid string) string { return filepath.Join(m.opts.StateDir, uuid+".json") }

func (m *Manager) backupFile(uuid string) string {
	return filepath.Join(m.opts.BackupsDir, uuid+".tar.gz")
}

func (m *Manager) save(uuid string, rec record) error {
	data, err := json.MarshalIndent(rec, "", "  ")
	if err != nil {
		return err
	}
	temp := m.stateFile(uuid) + ".tmp"
	if err := os.WriteFile(temp, data, 0o600); err != nil {
		return err
	}
	return os.Rename(temp, m.stateFile(uuid))
}

func (m *Manager) forget(uuid string) error {
	if err := os.Remove(m.stateFile(uuid)); err != nil && !errors.Is(err, fs.ErrNotExist) {
		return err
	}
	return nil
}

// Recover lädt gespeicherte Transfers nach einem Start des Daemons. Gesendete Server bleiben gesperrt.
// Ein Empfang kann nach einem Neustart nicht weiterlaufen (das Token der Quelle gilt nicht mehr): Er gilt
// als fehlgeschlagen und wird dem Panel gemeldet, das den Server hier dann löscht.
func (m *Manager) Recover() {
	items, err := os.ReadDir(m.opts.StateDir)
	if err != nil {
		m.opts.Logger.Warn("Transfers nicht lesbar", "error", err)
		return
	}
	for _, item := range items {
		uuid, ok := strings.CutSuffix(item.Name(), ".json")
		if !ok || !uuidPattern.MatchString(uuid) {
			if strings.HasSuffix(item.Name(), ".tmp") {
				_ = os.Remove(filepath.Join(m.opts.StateDir, item.Name()))
			}
			continue
		}
		data, err := os.ReadFile(m.stateFile(uuid))
		var rec record
		if err == nil {
			err = json.Unmarshal(data, &rec)
		}
		if err != nil {
			m.opts.Logger.Warn("Transfer-Zustand unlesbar, verworfen", "server", uuid, "error", err)
			_ = m.forget(uuid)
			continue
		}
		instance, err := m.opts.Servers.Get(uuid)
		if err != nil {
			m.opts.Logger.Warn("Transfer eines unbekannten Servers verworfen", "server", uuid)
			_ = m.forget(uuid)
			continue
		}
		if err := instance.BeginTransfer(); err != nil && !errors.Is(err, server.ErrTransferring) {
			m.opts.Logger.Warn("Server für den Transfer nicht gesperrt", "server", uuid, "error", err)
		}
		current := &entry{record: rec, cancel: func() {}, finished: closedChannel()}
		switch {
		case rec.Direction == DirectionOutgoing && rec.State == StateSent:
			m.opts.Logger.Info("Übertragener Server bleibt bis zur Freigabe durch das Panel gesperrt", "server", uuid)
		case rec.Direction == DirectionIncoming:
			if rec.State != StateFailed {
				current.State = StateFailed
				current.Error = "Die Ziel-Node wurde während des Transfers neu gestartet."
				if err := m.save(uuid, current.record); err != nil {
					m.opts.Logger.Warn("Transfer-Zustand nicht gespeichert", "server", uuid, "error", err)
				}
			}
			m.reportAsync(uuid, Result{Successful: false, Error: current.Error})
		default:
			m.opts.Logger.Warn("Unvollständiger Transfer verworfen", "server", uuid, "state", rec.State)
			_ = m.forget(uuid)
			instance.EndTransfer()
			continue
		}
		m.mu.Lock()
		m.entries[uuid] = current
		m.mu.Unlock()
	}
}

func closedChannel() chan struct{} {
	channel := make(chan struct{})
	close(channel)
	return channel
}

// Status liefert den Transfer eines Servers.
func (m *Manager) Status(uuid string) Status {
	m.mu.Lock()
	defer m.mu.Unlock()
	current, ok := m.entries[uuid]
	if !ok {
		return Status{State: StateNone}
	}
	started := current.StartedAt
	return Status{
		Direction: current.Direction,
		State:     current.State,
		Done:      current.done.Load(),
		Total:     current.total.Load(),
		Error:     current.Error,
		StartedAt: &started,
	}
}

// Prepare legt den Server als Ziel eines Transfers an: leer und gesperrt, bis Receive die Daten bringt.
func (m *Manager) Prepare(cfg server.Config) error {
	if err := cfg.Validate(); err != nil {
		return &server.Error{Code: "invalid_config", Status: http.StatusUnprocessableEntity, Message: err.Error()}
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if _, busy := m.entries[cfg.UUID]; busy {
		return ErrBusy
	}
	if _, err := m.opts.Servers.Get(cfg.UUID); err == nil {
		return ErrServerExists
	}
	volume := filepath.Join(m.opts.VolumesDir, cfg.UUID)
	if items, err := os.ReadDir(volume); err == nil && len(items) > 0 {
		return ErrTargetNotEmpty
	} else if err != nil && !errors.Is(err, fs.ErrNotExist) {
		return err
	}
	rec := record{Direction: DirectionIncoming, State: StatePrepared, Backups: []string{}, StartedAt: time.Now().UTC()}
	// Erst den Zustand, dann den Server: Nach einem Absturz dazwischen räumt Recover den Zustand auf.
	if err := m.save(cfg.UUID, rec); err != nil {
		return err
	}
	if _, err := m.opts.Servers.Put(cfg); err != nil {
		_ = m.forget(cfg.UUID)
		return err
	}
	instance, err := m.opts.Servers.Get(cfg.UUID)
	if err == nil {
		err = instance.BeginTransfer()
	}
	if err != nil {
		_ = m.forget(cfg.UUID)
		return err
	}
	m.entries[cfg.UUID] = &entry{record: rec, cancel: func() {}, finished: closedChannel()}
	return nil
}

// Receive nimmt die Daten der Quelle an. total ist die angekündigte Datenmenge (0 = unbekannt). Bei
// Erfolg ist der Server danach frei; bei einem Fehler bleibt er gesperrt, bis das Panel ihn löscht.
func (m *Manager) Receive(ctx context.Context, uuid string, total int64, reader *multipart.Reader) error {
	instance, err := m.opts.Servers.Get(uuid)
	if err != nil {
		return err
	}
	m.mu.Lock()
	current, ok := m.entries[uuid]
	if !ok || current.Direction != DirectionIncoming || current.State != StatePrepared {
		m.mu.Unlock()
		return ErrInvalidState
	}
	jobCtx, cancel := context.WithCancel(m.ctx)
	stop := context.AfterFunc(ctx, cancel)
	current.State = StateReceiving
	current.cancel = cancel
	current.finished = make(chan struct{})
	current.done.Store(0)
	current.SetTotal(total)
	m.wg.Add(1)
	m.mu.Unlock()
	defer m.wg.Done()
	defer stop()
	defer cancel()

	received, err := m.receive(jobCtx, instance, reader, current)
	// Alle Folgen vor dem Schließen von finished, damit Release danach einen festen Stand vorfindet
	m.mu.Lock()
	current.Backups = append(current.Backups, received...)
	if err != nil {
		current.State = StateFailed
		current.Error = errorMessage(err)
		rec := current.record
		m.mu.Unlock()
		m.opts.Logger.Warn("Transfer nicht empfangen", "server", uuid, "error", err)
		if saveErr := m.save(uuid, rec); saveErr != nil {
			m.opts.Logger.Warn("Transfer-Zustand nicht gespeichert", "server", uuid, "error", saveErr)
		}
		close(current.finished)
		m.reportAsync(uuid, Result{Successful: false, Error: rec.Error})
		return failed(rec.Error)
	}
	delete(m.entries, uuid)
	m.mu.Unlock()
	if err := m.forget(uuid); err != nil {
		m.opts.Logger.Warn("Transfer-Zustand nicht entfernt", "server", uuid, "error", err)
	}
	instance.EndTransfer()
	close(current.finished)
	m.opts.Logger.Info("Transfer empfangen", "server", uuid, "backups", len(received))
	m.reportAsync(uuid, Result{Successful: true})
	return nil
}

// receive liest die Teile der Reihe nach: zuerst das Archiv mit Prüfsumme, danach die Backups.
// Geliefert werden die vollständig empfangenen Backups, auch im Fehlerfall (für das Aufräumen).
func (m *Manager) receive(ctx context.Context, instance *server.Server, reader *multipart.Reader, progress *entry) ([]string, error) {
	var received []string
	archiveSum := ""
	archiveVerified := false
	pendingBackup, pendingSum := "", ""
	for {
		part, err := reader.NextPart()
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			if ctxErr := ctx.Err(); ctxErr != nil {
				return received, ctxErr
			}
			return received, fmt.Errorf("Datenstrom der Quelle abgebrochen: %w", err)
		}
		name := part.FormName()
		switch {
		case name == partArchive && archiveSum == "":
			hasher := sha256.New()
			if _, err := instance.Files().RestoreBackup(ctx, io.TeeReader(part, hasher), true, progress); err != nil {
				return received, err
			}
			// Rest des gzip-Rahmens für die Prüfsumme
			if _, err := io.Copy(hasher, part); err != nil {
				return received, fmt.Errorf("Datenstrom der Quelle abgebrochen: %w", err)
			}
			archiveSum = checksum(hasher)
		case name == partArchiveChecksum && archiveSum != "" && !archiveVerified:
			if expected, err := readSmall(part); err != nil || expected != archiveSum {
				return received, errors.New("Die Prüfsumme der Server-Dateien stimmt nicht.")
			}
			archiveVerified = true
		case strings.HasPrefix(name, partBackup) && archiveVerified && pendingBackup == "":
			id := strings.TrimPrefix(name, partBackup)
			if !uuidPattern.MatchString(id) || containsString(received, id) {
				return received, errors.New("Ungültiges Backup im Datenstrom.")
			}
			sum, err := m.writeBackup(ctx, id, part, progress)
			if err != nil {
				return received, err
			}
			pendingBackup, pendingSum = id, sum
		case strings.HasPrefix(name, partBackupChecksum) && pendingBackup != "" &&
			strings.TrimPrefix(name, partBackupChecksum) == pendingBackup:
			partial := m.backupFile(pendingBackup) + ".part"
			if expected, err := readSmall(part); err != nil || expected != pendingSum {
				_ = os.Remove(partial)
				return received, fmt.Errorf("Die Prüfsumme des Backups %s stimmt nicht.", pendingBackup)
			}
			if err := os.Rename(partial, m.backupFile(pendingBackup)); err != nil {
				_ = os.Remove(partial)
				return received, err
			}
			received = append(received, pendingBackup)
			pendingBackup = ""
		default:
			return received, fmt.Errorf("Unerwarteter Teil %q im Datenstrom.", truncate(name, 80))
		}
		_ = part.Close()
	}
	if pendingBackup != "" {
		_ = os.Remove(m.backupFile(pendingBackup) + ".part")
		return received, errors.New("Die Quelle hat ein Backup ohne Prüfsumme geschickt.")
	}
	if !archiveVerified {
		return received, errors.New("Die Quelle hat die Server-Dateien nicht vollständig geschickt.")
	}
	return received, nil
}

func (m *Manager) writeBackup(ctx context.Context, id string, content io.Reader, progress *entry) (string, error) {
	final := m.backupFile(id)
	if _, err := os.Lstat(final); err == nil {
		return "", fmt.Errorf("Das Backup %s liegt auf dieser Node bereits.", id)
	}
	partial := final + ".part"
	file, err := os.OpenFile(partial, os.O_CREATE|os.O_TRUNC|os.O_WRONLY, 0o600)
	if err != nil {
		return "", err
	}
	hasher := sha256.New()
	_, err = io.Copy(io.MultiWriter(file, hasher), &progressReader{ctx: ctx, reader: content, progress: progress})
	if syncErr := file.Sync(); err == nil {
		err = syncErr
	}
	if closeErr := file.Close(); err == nil {
		err = closeErr
	}
	if err != nil {
		_ = os.Remove(partial)
		if ctxErr := ctx.Err(); ctxErr != nil {
			return "", ctxErr
		}
		return "", fmt.Errorf("Backup %s nicht empfangen: %w", id, err)
	}
	return checksum(hasher), nil
}

// SendRequest nennt das Ziel eines Transfers (POST /api/servers/{uuid}/transfer).
type SendRequest struct {
	// URL ist der Empfangs-Endpunkt des Ziels (…/api/transfers/{uuid}/archive).
	URL string `json:"url"`
	// Token ist das Einmal-Token des Panels für das Ziel.
	Token string `json:"token"`
	// Backups sind lokale Backups, die mit umziehen.
	Backups []string `json:"backups"`
}

func (r SendRequest) validate(uuid string) error {
	target, err := url.Parse(r.URL)
	if err != nil || (target.Scheme != "https" && target.Scheme != "http") || target.Host == "" || target.User != nil {
		return ErrInvalidRequest
	}
	if !strings.HasSuffix(target.Path, "/api/transfers/"+uuid+"/archive") {
		return ErrInvalidRequest
	}
	if r.Token == "" || len(r.Token) > 8192 || strings.ContainsAny(r.Token, " \r\n") || len(r.Backups) > 1000 {
		return ErrInvalidRequest
	}
	for _, id := range r.Backups {
		if !uuidPattern.MatchString(id) {
			return ErrInvalidRequest
		}
	}
	return nil
}

// Send startet das Senden im Hintergrund. Ein laufender Server wird vorher gestoppt.
func (m *Manager) Send(uuid string, request SendRequest) error {
	if err := request.validate(uuid); err != nil {
		return err
	}
	instance, err := m.opts.Servers.Get(uuid)
	if err != nil {
		return err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if _, busy := m.entries[uuid]; busy {
		return ErrBusy
	}
	if err := instance.BeginTransfer(); err != nil {
		return err
	}
	jobCtx, cancel := context.WithCancel(m.ctx)
	current := &entry{
		record:   record{Direction: DirectionOutgoing, State: StateSending, Backups: []string{}, StartedAt: time.Now().UTC()},
		cancel:   cancel,
		finished: make(chan struct{}),
	}
	m.entries[uuid] = current
	m.wg.Add(1)
	go func() {
		defer m.wg.Done()
		defer cancel()
		sent, err := m.send(jobCtx, instance, request, current)
		m.finishSend(uuid, instance, current, sent, err)
	}()
	return nil
}

func (m *Manager) finishSend(uuid string, instance *server.Server, current *entry, sent []string, err error) {
	if err == nil {
		rec := record{Direction: DirectionOutgoing, State: StateSent, Backups: sent, StartedAt: current.StartedAt}
		if saveErr := m.save(uuid, rec); saveErr != nil {
			// Ohne gespeicherten Zustand wäre der Server nach einem Neustart wieder frei; trotzdem gesendet.
			m.opts.Logger.Error("Transfer-Zustand nicht gespeichert", "server", uuid, "error", saveErr)
		}
		m.mu.Lock()
		current.State = StateSent
		current.Backups = sent
		m.mu.Unlock()
		close(current.finished)
		m.opts.Logger.Info("Transfer gesendet", "server", uuid, "backups", len(sent))
		return
	}
	m.mu.Lock()
	if m.entries[uuid] == current {
		delete(m.entries, uuid)
	}
	m.mu.Unlock()
	instance.EndTransfer()
	close(current.finished)
	if errors.Is(err, context.Canceled) && m.ctx.Err() != nil {
		// Der Daemon wird beendet; das Ziel meldet den abgerissenen Datenstrom
		return
	}
	m.opts.Logger.Warn("Transfer nicht gesendet", "server", uuid, "error", err)
	m.reportAsync(uuid, Result{Successful: false, Error: errorMessage(err)})
}

// send stoppt den Server und schickt Archiv und Backups an das Ziel; geliefert werden die gesendeten Backups.
func (m *Manager) send(ctx context.Context, instance *server.Server, request SendRequest, progress *entry) ([]string, error) {
	if err := instance.StopForTransfer(ctx); err != nil {
		return nil, fmt.Errorf("Server nicht gestoppt: %w", err)
	}
	var backups []string
	total := instance.Snapshot().DiskBytes
	for _, id := range request.Backups {
		info, err := os.Stat(m.backupFile(id))
		if err != nil {
			m.opts.Logger.Warn("Lokales Backup fehlt, wird nicht übertragen", "server", instance.UUID(), "backup", id, "error", err)
			continue
		}
		backups = append(backups, id)
		total += info.Size()
	}
	progress.SetTotal(total)

	reader, writer := io.Pipe()
	body := multipart.NewWriter(writer)
	written := make(chan error, 1)
	go func() {
		err := m.writeParts(ctx, instance.Files(), body, backups, progress)
		if err == nil {
			err = body.Close()
		}
		writer.CloseWithError(err)
		written <- err
	}()
	httpRequest, err := http.NewRequestWithContext(ctx, http.MethodPost, request.URL, reader)
	if err != nil {
		reader.CloseWithError(err)
		<-written
		return nil, err
	}
	httpRequest.Header.Set("Authorization", "Bearer "+request.Token)
	httpRequest.Header.Set("Content-Type", body.FormDataContentType())
	httpRequest.Header.Set(TotalHeader, strconv.FormatInt(total, 10))
	response, err := m.opts.HTTPClient.Do(httpRequest)
	if err != nil {
		reader.CloseWithError(err)
		writeErr := <-written
		if writeErr != nil && !errors.Is(writeErr, err) && !errors.Is(writeErr, io.ErrClosedPipe) {
			return nil, writeErr
		}
		return nil, fmt.Errorf("Ziel-Node nicht erreichbar: %w", err)
	}
	defer response.Body.Close()
	answer, _ := io.ReadAll(io.LimitReader(response.Body, 64*1024))
	// Antwortet das Ziel vorzeitig (Fehler), muss das Packen ebenfalls enden
	reader.CloseWithError(io.ErrClosedPipe)
	writeErr := <-written
	if response.StatusCode < 200 || response.StatusCode > 299 {
		var failure struct {
			Message string `json:"message"`
		}
		message := http.StatusText(response.StatusCode)
		if json.Unmarshal(answer, &failure) == nil && failure.Message != "" {
			message = failure.Message
		}
		return nil, fmt.Errorf("Ziel-Node lehnt ab (HTTP %d): %s", response.StatusCode, message)
	}
	if writeErr != nil {
		return nil, writeErr
	}
	return backups, nil
}

func (m *Manager) writeParts(ctx context.Context, volume *files.Filesystem, body *multipart.Writer, backups []string, progress *entry) error {
	part, err := body.CreateFormFile(partArchive, "archive.tar.gz")
	if err != nil {
		return err
	}
	hasher := sha256.New()
	if _, err := volume.WriteBackup(ctx, io.MultiWriter(part, hasher), nil, progress); err != nil {
		return err
	}
	if err := body.WriteField(partArchiveChecksum, checksum(hasher)); err != nil {
		return err
	}
	for _, id := range backups {
		file, err := os.Open(m.backupFile(id))
		if err != nil {
			return fmt.Errorf("Backup %s nicht lesbar: %w", id, err)
		}
		part, err := body.CreateFormFile(partBackup+id, id+".tar.gz")
		if err != nil {
			file.Close()
			return err
		}
		hasher := sha256.New()
		_, err = io.Copy(io.MultiWriter(part, hasher), &progressReader{ctx: ctx, reader: file, progress: progress})
		file.Close()
		if err != nil {
			return err
		}
		if err := body.WriteField(partBackupChecksum+id, checksum(hasher)); err != nil {
			return err
		}
	}
	return nil
}

// Abort bricht ein Senden ab oder gibt einen gesendeten Server auf der Quelle wieder frei (der Transfer
// ist gescheitert, der Server bleibt hier). Ohne Transfer passiert nichts.
func (m *Manager) Abort(ctx context.Context, uuid string) error {
	m.mu.Lock()
	current, ok := m.entries[uuid]
	m.mu.Unlock()
	if !ok {
		return nil
	}
	if current.Direction != DirectionOutgoing {
		return ErrInvalidState
	}
	current.cancel()
	select {
	case <-current.finished:
	case <-ctx.Done():
		return ctx.Err()
	}
	m.mu.Lock()
	if m.entries[uuid] != current {
		// Das Senden ist gescheitert und hat den Server schon freigegeben
		m.mu.Unlock()
		return nil
	}
	delete(m.entries, uuid)
	m.mu.Unlock()
	if err := m.forget(uuid); err != nil {
		return err
	}
	if instance, err := m.opts.Servers.Get(uuid); err == nil {
		instance.EndTransfer()
	}
	return nil
}

// Release beendet den Transfer eines Servers, bevor er gelöscht wird: Die Quelle entfernt die
// übertragenen Backups (sie liegen jetzt auf dem Ziel), das Ziel bricht einen Empfang ab und entfernt
// empfangene Backups. Ein Senden, das noch läuft, wird nicht abgebrochen (ErrBusy); kurz vor dem Ende
// wartet Release darauf, solange ctx es zulässt.
func (m *Manager) Release(ctx context.Context, uuid string) error {
	m.mu.Lock()
	current, ok := m.entries[uuid]
	m.mu.Unlock()
	if !ok {
		return nil
	}
	if current.Direction == DirectionIncoming {
		current.cancel()
	}
	select {
	case <-current.finished:
	case <-ctx.Done():
		return ErrBusy
	}
	m.mu.Lock()
	if m.entries[uuid] != current {
		m.mu.Unlock()
		return nil
	}
	delete(m.entries, uuid)
	backups := append([]string(nil), current.Backups...)
	m.mu.Unlock()
	var errs []error
	for _, id := range backups {
		if err := os.Remove(m.backupFile(id)); err != nil && !errors.Is(err, fs.ErrNotExist) {
			errs = append(errs, err)
		}
	}
	if err := m.forget(uuid); err != nil {
		errs = append(errs, err)
	}
	if instance, err := m.opts.Servers.Get(uuid); err == nil {
		instance.EndTransfer()
	}
	return errors.Join(errs...)
}

// reportAsync meldet ein Ergebnis mit Wiederholungen an das Panel.
func (m *Manager) reportAsync(uuid string, result Result) {
	m.wg.Add(1)
	go func() {
		defer m.wg.Done()
		for attempt := 1; ; attempt++ {
			ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
			err := m.opts.Panel.ReportTransfer(ctx, uuid, result)
			cancel()
			if err == nil {
				return
			}
			m.opts.Logger.Warn("Transfer-Ergebnis nicht an das Panel gemeldet", "server", uuid, "attempt", attempt, "error", err)
			if attempt >= reportAttempts {
				return
			}
			select {
			case <-time.After(m.opts.RetryDelay * time.Duration(attempt)):
			case <-m.ctx.Done():
				return
			}
		}
	}()
}

type progressReader struct {
	ctx      context.Context
	reader   io.Reader
	progress *entry
}

func (r *progressReader) Read(p []byte) (int, error) {
	if err := r.ctx.Err(); err != nil {
		return 0, err
	}
	n, err := r.reader.Read(p)
	r.progress.Add(int64(n))
	return n, err
}

func readSmall(reader io.Reader) (string, error) {
	data, err := io.ReadAll(io.LimitReader(reader, 129))
	if err != nil || len(data) > 128 {
		return "", errors.New("zu lang")
	}
	return strings.TrimSpace(string(data)), nil
}

func containsString(list []string, value string) bool {
	for _, item := range list {
		if item == value {
			return true
		}
	}
	return false
}

func checksum(h hash.Hash) string { return "sha256:" + hex.EncodeToString(h.Sum(nil)) }

func truncate(text string, limit int) string {
	if len(text) > limit {
		return text[:limit]
	}
	return text
}

// errorMessage kürzt Fehlermeldungen für Panel und Quelle.
func errorMessage(err error) string {
	var fileErr *files.Error
	if errors.As(err, &fileErr) {
		return fileErr.Message
	}
	var serverErr *server.Error
	if errors.As(err, &serverErr) {
		return serverErr.Message
	}
	if errors.Is(err, context.Canceled) {
		return "Abgebrochen."
	}
	return truncate(fmt.Sprint(err), 500)
}
