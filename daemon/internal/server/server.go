package server

import (
	"bufio"
	"context"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/lostevo/gameserverpanel/daemon/internal/configfiles"
	"github.com/lostevo/gameserverpanel/daemon/internal/files"
)

// State ist der Power-Zustand eines Servers.
type State string

const (
	StateOffline  State = "offline"
	StateStarting State = "starting"
	StateRunning  State = "running"
	StateStopping State = "stopping"
)

const (
	consoleLines    = 500
	installLines    = 2000
	maxLineLength   = 4096
	crashWindow     = 10 * time.Minute
	systemPrefix    = "[GSP] "
	containerPrefix = "gsp-"
	containerHome   = "/home/container"
)

// Env sind die gemeinsamen Abhängigkeiten aller Server einer Node.
type Env struct {
	Runtime  Runtime
	Reporter Reporter
	Logger   *slog.Logger

	// Verzeichnisse auf der Node
	VolumesDir string
	LogsDir    string
	InstallDir string

	Network         string
	ContainerUID    int
	ContainerGID    int
	Timezone        string
	PidsLimit       int64
	TmpfsSizeMB     int
	InstallerMemory int64

	// StopTimeout: Wartezeit nach dem Stoppbefehl bis SIGTERM; TermTimeout: danach bis SIGKILL.
	StopTimeout time.Duration
	TermTimeout time.Duration
	// CrashBackoff sind die Wartezeiten vor dem 1., 2., 3. … Neustart nach einem Absturz.
	CrashBackoff []time.Duration
	Now          func() time.Time
	// Location bestimmt den Tageswechsel der Konsolen-Logs (Standard UTC).
	Location *time.Location
	// LogRetentionDays: so viele Tage bleiben Konsolen-Logs erhalten (Standard 14).
	LogRetentionDays int
	// FilePull steuert Downloads per URL in den Dateimanager.
	FilePull files.PullOptions
	// Git holt GitHub-Repositories vor dem Start; GitStateDir merkt sich je Server die geholten Commits.
	// Ohne Git werden verbundene Repositories übergangen.
	Git         GitClient
	GitStateDir string
}

// Snapshot ist der Zustand für die API (daemonServerStateSchema in packages/shared).
type Snapshot struct {
	UUID       string `json:"uuid"`
	State      State  `json:"state"`
	Installing bool   `json:"installing"`
	Restoring  bool   `json:"restoring"`
	// Transferring: Der Server wird auf eine andere Node übertragen (Quelle) oder von dort empfangen (Ziel).
	Transferring bool    `json:"transferring"`
	Suspended    bool    `json:"suspended"`
	DiskBytes    int64   `json:"diskBytes"`
	Crashes      int     `json:"crashes"`
	ExitCode     *int    `json:"exitCode"`
	LastError    *string `json:"lastError"`
}

// Server ist ein Game-Server dieser Node.
type Server struct {
	env *Env
	// uuid ändert sich nie und darf ohne Sperre gelesen werden.
	uuid string

	mu         sync.Mutex
	cfg        Config
	state      State
	installing bool
	// importing: Die Dateien werden gerade verschoben (Pelican-Import); Start, Installation und Dateizugriff ruhen.
	importing bool
	// restoring: Ein Backup wird zurückgespielt; Start, Installation, Umzug und Dateizugriff ruhen.
	restoring bool
	// transferring: Der Server zieht auf eine andere Node um oder kommt gerade an; er bleibt aus.
	transferring     bool
	deleted          bool
	diskBytes        int64
	crashes          []time.Time
	exitCode         *int
	lastError        string
	attachment       Attachment
	stopRequested    bool
	killRequested    bool
	restartAfterStop bool
	crashTimer       *time.Timer
	stopTimer        *time.Timer
	installCancel    context.CancelFunc
	// exited wird geschlossen, sobald der Server wieder offline ist.
	exited chan struct{}

	// outputMu hält Verlauf und Ereignisse in derselben Reihenfolge (Sperr-Reihenfolge: mu vor outputMu).
	outputMu   sync.Mutex
	console    *ring
	installLog *ring
	events     *bus
	log        *consoleLog
	metrics    *metricRecorder
	files      *files.Filesystem

	// Messwerte des laufenden Containers
	lastStats   *Stats
	startedAt   time.Time
	statsCancel context.CancelFunc
}

func newServer(env *Env, cfg Config) *Server {
	exited := make(chan struct{})
	close(exited)
	s := &Server{
		env:        env,
		uuid:       cfg.UUID,
		cfg:        cfg,
		state:      StateOffline,
		exited:     exited,
		console:    newRing(consoleLines),
		installLog: newRing(installLines),
		events:     newBus(),
		log:        newConsoleLog(filepath.Join(env.LogsDir, cfg.UUID), env.Location, env.Now, env.Logger.With("server", cfg.UUID)),
		metrics:    newMetricRecorder(),
	}
	s.files = s.newFilesystem(cfg)
	return s
}

// UUID des Servers.
func (s *Server) UUID() string { return s.uuid }

// Config liefert eine Kopie der aktuellen Konfiguration.
func (s *Server) Config() Config {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.cfg
}

func (s *Server) containerName() string { return containerPrefix + s.uuid }
func (s *Server) installerName() string { return containerPrefix + s.uuid + "-installer" }

// VolumePath ist das Verzeichnis, das im Container /home/container ist.
func (s *Server) VolumePath() string {
	return filepath.Join(s.env.VolumesDir, s.UUID())
}

func (s *Server) logger() *slog.Logger {
	return s.env.Logger.With("server", s.uuid)
}

// Snapshot liefert den Zustand.
func (s *Server) Snapshot() Snapshot {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.snapshotLocked()
}

func (s *Server) snapshotLocked() Snapshot {
	s.pruneCrashes()
	snapshot := Snapshot{
		UUID:         s.cfg.UUID,
		State:        s.state,
		Installing:   s.installing,
		Restoring:    s.restoring,
		Transferring: s.transferring,
		Suspended:    s.cfg.Suspended,
		DiskBytes:    s.diskBytes,
		Crashes:      len(s.crashes),
		ExitCode:     s.exitCode,
	}
	if s.lastError != "" {
		message := s.lastError
		snapshot.LastError = &message
	}
	return snapshot
}

// Console liefert die letzten Konsolenzeilen.
func (s *Server) Console(limit int) []string { return s.console.snapshot(limit) }

// InstallLog liefert die letzten Zeilen der Installation.
func (s *Server) InstallLog(limit int) []string { return s.installLog.snapshot(limit) }

// notifyLocked meldet den aktuellen Zustand an alle Abonnenten.
func (s *Server) notifyLocked() {
	s.events.publish(Event{Type: EventStatus, Status: s.snapshotLocked()})
}

// Subscribe abonniert die Ereignisse des Servers. Der Aufrufer muss Close aufrufen.
func (s *Server) Subscribe() *Subscription {
	return s.events.subscribe()
}

// History ist der Stand eines Servers beim Abonnieren.
type History struct {
	Status  Snapshot
	Stats   *Stats
	Console []string
	Install []string
}

// SubscribeWithHistory abonniert die Ereignisse und liefert gleichzeitig den Verlauf: jede Zeile und
// jeder Zustand steht entweder im Verlauf oder kommt als Ereignis, nie beides und nie keins.
func (s *Server) SubscribeWithHistory(consoleLimit, installLimit int) (*Subscription, History) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.outputMu.Lock()
	defer s.outputMu.Unlock()
	history := History{
		Status:  s.snapshotLocked(),
		Console: s.console.snapshot(consoleLimit),
		Install: s.installLog.snapshot(installLimit),
	}
	if s.lastStats != nil && s.state != StateOffline {
		stats := *s.lastStats
		history.Stats = &stats
	}
	return s.events.subscribe(), history
}

// Subscribers ist die Zahl der aktiven Abonnements.
func (s *Server) Subscribers() int {
	return s.events.count()
}

// addConsole nimmt eine Konsolenzeile auf: Verlauf, Logdatei und Abonnenten.
func (s *Server) addConsole(line string) {
	s.outputMu.Lock()
	s.console.add(line)
	s.events.publish(Event{Type: EventConsole, Line: line})
	s.outputMu.Unlock()
	s.log.write(line)
}

func (s *Server) systemLine(format string, args ...any) {
	s.addConsole(systemPrefix + fmt.Sprintf(format, args...))
}

func (s *Server) pruneCrashes() {
	cutoff := s.env.Now().Add(-crashWindow)
	kept := s.crashes[:0]
	for _, at := range s.crashes {
		if at.After(cutoff) {
			kept = append(kept, at)
		}
	}
	s.crashes = kept
}

// update übernimmt eine neue Konfiguration; sie gilt ab dem nächsten Start.
func (s *Server) update(cfg Config) {
	s.mu.Lock()
	suspensionChanged := s.cfg.Suspended != cfg.Suspended
	s.cfg = cfg
	s.files.SetDenylist(cfg.FileDenylist)
	stop := cfg.Suspended && s.state != StateOffline
	if suspensionChanged {
		s.notifyLocked()
	}
	s.mu.Unlock()
	if stop {
		s.systemLine("Server wurde gesperrt und wird gestoppt.")
		_ = s.Stop()
	}
}

// diskLimitBytes ist das Disk-Limit in Byte, 0 = unbegrenzt.
func (s *Server) diskLimitBytes() int64 {
	return int64(s.cfg.Limits.Disk) * 1024 * 1024
}

// Start startet den Server im Hintergrund. Die Vorbedingungen werden sofort geprüft.
func (s *Server) Start() error {
	s.mu.Lock()
	defer s.mu.Unlock()
	switch {
	case s.deleted:
		return ErrNotFound
	case s.installing:
		return ErrInstalling
	case s.importing:
		return ErrImporting
	case s.restoring:
		return ErrRestoring
	case s.transferring:
		return ErrTransferring
	case s.cfg.Suspended:
		return ErrSuspended
	case s.state != StateOffline:
		return ErrRunning
	case s.diskLimitBytes() > 0 && s.diskBytes > s.diskLimitBytes():
		return ErrDiskExceeded
	}
	if s.crashTimer != nil {
		s.crashTimer.Stop()
		s.crashTimer = nil
	}
	s.state = StateStarting
	s.stopRequested = false
	s.killRequested = false
	s.restartAfterStop = false
	s.lastError = ""
	s.exited = make(chan struct{})
	cfg := s.cfg
	s.notifyLocked()
	go s.boot(cfg)
	return nil
}

// BeginImport reserviert den Server für das Verschieben seiner Dateien. Er muss offline sein, darf
// nicht installiert werden und keine Datei-Aufträge haben. EndImport gibt ihn wieder frei.
func (s *Server) BeginImport() error {
	s.mu.Lock()
	defer s.mu.Unlock()
	switch {
	case s.deleted:
		return ErrNotFound
	case s.installing:
		return ErrInstalling
	case s.importing:
		return ErrImporting
	case s.restoring:
		return ErrRestoring
	case s.transferring:
		return ErrTransferring
	case s.state != StateOffline:
		return ErrRunning
	}
	for _, job := range s.files.Jobs() {
		if job.FinishedAt == nil {
			return ErrFileJobs
		}
	}
	if s.crashTimer != nil {
		s.crashTimer.Stop()
		s.crashTimer = nil
	}
	s.importing = true
	return nil
}

// BeginRestore reserviert den Server zum Zurückspielen eines Backups, mit denselben Vorbedingungen wie
// BeginImport. EndRestore gibt ihn wieder frei.
func (s *Server) BeginRestore() error {
	s.mu.Lock()
	defer s.mu.Unlock()
	switch {
	case s.deleted:
		return ErrNotFound
	case s.installing:
		return ErrInstalling
	case s.importing:
		return ErrImporting
	case s.restoring:
		return ErrRestoring
	case s.transferring:
		return ErrTransferring
	case s.state != StateOffline:
		return ErrRunning
	}
	for _, job := range s.files.Jobs() {
		if job.FinishedAt == nil {
			return ErrFileJobs
		}
	}
	if s.crashTimer != nil {
		s.crashTimer.Stop()
		s.crashTimer = nil
	}
	s.restoring = true
	s.notifyLocked()
	return nil
}

// EndRestore beendet die Reservierung aus BeginRestore.
func (s *Server) EndRestore() {
	s.mu.Lock()
	s.restoring = false
	s.notifyLocked()
	s.mu.Unlock()
}

// Restoring meldet, ob gerade ein Backup zurückgespielt wird.
func (s *Server) Restoring() bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.restoring
}

// BeginTransfer reserviert den Server für einen Transfer: Er startet nicht mehr, Installation, Umzug,
// Wiederherstellung und Dateizugriff ruhen. Ein laufender Server darf laufen; StopForTransfer hält ihn an.
// EndTransfer gibt ihn wieder frei.
func (s *Server) BeginTransfer() error {
	s.mu.Lock()
	defer s.mu.Unlock()
	switch {
	case s.deleted:
		return ErrNotFound
	case s.installing:
		return ErrInstalling
	case s.importing:
		return ErrImporting
	case s.restoring:
		return ErrRestoring
	case s.transferring:
		return ErrTransferring
	}
	for _, job := range s.files.Jobs() {
		if job.FinishedAt == nil {
			return ErrFileJobs
		}
	}
	if s.crashTimer != nil {
		s.crashTimer.Stop()
		s.crashTimer = nil
	}
	s.transferring = true
	s.restartAfterStop = false
	s.notifyLocked()
	return nil
}

// EndTransfer beendet die Reservierung aus BeginTransfer.
func (s *Server) EndTransfer() {
	s.mu.Lock()
	s.transferring = false
	s.notifyLocked()
	s.mu.Unlock()
}

// Transferring meldet, ob der Server gerade übertragen wird.
func (s *Server) Transferring() bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.transferring
}

// StopForTransfer hält den Server mit dem Stoppbefehl an und wartet, bis er aus ist. Reagiert er nicht,
// wird er nach StopTimeout und TermTimeout (die Eskalation von Stop) zusätzlich hart beendet.
func (s *Server) StopForTransfer(ctx context.Context) error {
	s.mu.Lock()
	offline := s.state == StateOffline
	exited := s.exited
	s.mu.Unlock()
	if offline {
		return nil
	}
	s.systemLine("Server wird für den Transfer auf eine andere Node gestoppt.")
	if err := s.Stop(); err != nil && !errors.Is(err, ErrNotRunning) {
		return err
	}
	grace := time.NewTimer(s.env.StopTimeout + s.env.TermTimeout + 10*time.Second)
	defer grace.Stop()
	select {
	case <-exited:
		return nil
	case <-ctx.Done():
		return ctx.Err()
	case <-grace.C:
	}
	if err := s.Kill(); err != nil && !errors.Is(err, ErrNotRunning) {
		return err
	}
	select {
	case <-exited:
		return nil
	case <-ctx.Done():
		return ctx.Err()
	case <-time.After(30 * time.Second):
		return errors.New("Der Server lässt sich nicht beenden.")
	}
}

// EndImport beendet die Reservierung aus BeginImport; diskBytes misst der nächste Lauf neu.
func (s *Server) EndImport() {
	s.mu.Lock()
	s.importing = false
	s.mu.Unlock()
}

// Importing meldet, ob die Dateien gerade verschoben werden.
func (s *Server) Importing() bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.importing
}

// abortBoot setzt den Server nach einem gescheiterten Start auf offline.
func (s *Server) abortBoot(message string, err error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if err != nil {
		s.logger().Warn(message, "error", err)
		s.lastError = truncate(message+": "+err.Error(), 500)
		s.systemLine("%s: %v", message, err)
	} else {
		s.systemLine("%s", message)
	}
	s.state = StateOffline
	s.attachment = nil
	s.restartAfterStop = false
	close(s.exited)
	s.notifyLocked()
}

func (s *Server) stopWhileBooting() bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.stopRequested || s.deleted
}

func (s *Server) boot(cfg Config) {
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Minute)
	defer cancel()
	runtime := s.env.Runtime
	s.systemLine("Server wird gestartet …")

	if err := s.prepareVolume(); err != nil {
		s.abortBoot("Server-Verzeichnis nicht nutzbar", err)
		return
	}
	s.syncRepos(ctx, cfg)
	if s.stopWhileBooting() {
		s.abortBoot("Start abgebrochen.", nil)
		return
	}
	s.systemLine("Lade Image %s …", cfg.Image)
	if err := runtime.PullImage(ctx, cfg.Image, func(line string) { s.systemLine("%s", line) }); err != nil {
		s.abortBoot("Image nicht verfügbar", err)
		return
	}
	gateway, err := runtime.EnsureNetwork(ctx, s.env.Network)
	if err != nil {
		s.abortBoot("Netzwerk nicht verfügbar", err)
		return
	}
	if err := s.applyConfigFiles(cfg, gateway); err != nil {
		s.systemLine("Konfigurationsdateien teilweise nicht angepasst: %v", err)
	}
	if s.stopWhileBooting() {
		s.abortBoot("Start abgebrochen.", nil)
		return
	}
	if err := runtime.CreateContainer(ctx, s.containerSpec(cfg)); err != nil {
		s.abortBoot("Container nicht erstellt", err)
		return
	}
	attachment, err := runtime.AttachContainer(ctx, s.containerName())
	if err != nil {
		s.abortBoot("Konsole nicht verbunden", err)
		return
	}
	if err := runtime.StartContainer(ctx, s.containerName()); err != nil {
		attachment.Close()
		s.abortBoot("Container nicht gestartet", err)
		return
	}
	s.mu.Lock()
	s.attachment = attachment
	if len(cfg.StartupDone) == 0 && s.state == StateStarting {
		s.state = StateRunning
		s.notifyLocked()
	}
	s.startStatsLocked(s.env.Now())
	stopNow, killNow := s.stopRequested, s.killRequested
	s.mu.Unlock()
	go s.readOutput(attachment, cfg.StartupDone)
	go s.waitForExit()
	switch {
	case killNow:
		// Kill kam während des Starts: jetzt ausführen
		_ = runtime.SignalContainer(context.Background(), s.containerName(), "SIGKILL")
	case stopNow:
		s.mu.Lock()
		s.sendStopLocked()
		s.mu.Unlock()
	}
}

// attach verbindet sich nach einem Neustart des Daemons mit einem bereits laufenden Container.
func (s *Server) attach(ctx context.Context, startedAt time.Time) error {
	attachment, err := s.env.Runtime.AttachContainer(ctx, s.containerName())
	if err != nil {
		return err
	}
	s.mu.Lock()
	s.state = StateRunning
	s.attachment = attachment
	s.stopRequested = false
	s.killRequested = false
	s.exited = make(chan struct{})
	s.startStatsLocked(startedAt)
	s.notifyLocked()
	s.mu.Unlock()
	s.systemLine("Daemon neu gestartet, Konsole wieder verbunden.")
	go s.readOutput(attachment, nil)
	go s.waitForExit()
	return nil
}

func (s *Server) readOutput(attachment Attachment, done []string) {
	reader := bufio.NewReaderSize(attachment, 64*1024)
	var line strings.Builder
	flush := func() {
		text := sanitizeLine(line.String())
		line.Reset()
		s.addConsole(text)
		s.mu.Lock()
		if s.state == StateStarting {
			for _, marker := range done {
				if strings.Contains(text, marker) {
					s.state = StateRunning
					s.notifyLocked()
					break
				}
			}
		}
		s.mu.Unlock()
	}
	for {
		b, err := reader.ReadByte()
		if err != nil {
			if line.Len() > 0 {
				flush()
			}
			return
		}
		switch b {
		case '\n':
			flush()
		case '\r':
			// \r\n (TTY) und \r allein (Fortschrittsanzeigen) beenden die Zeile
			if next, peekErr := reader.Peek(1); peekErr == nil && next[0] == '\n' {
				_, _ = reader.ReadByte()
			}
			flush()
		default:
			if line.Len() < maxLineLength {
				line.WriteByte(b)
			}
		}
	}
}

func sanitizeLine(line string) string {
	if !utf8.ValidString(line) {
		line = strings.ToValidUTF8(line, "�")
	}
	return truncate(line, maxLineLength)
}

func truncate(text string, limit int) string {
	if len(text) <= limit {
		return text
	}
	cut := limit
	for cut > 0 && !utf8.RuneStart(text[cut]) {
		cut--
	}
	return text[:cut]
}

func (s *Server) waitForExit() {
	exitCode, oomKilled, err := s.env.Runtime.WaitContainer(context.Background(), s.containerName())
	if err != nil {
		s.logger().Warn("Warten auf Container fehlgeschlagen", "error", err)
		exitCode = -1
	}
	s.mu.Lock()
	if s.attachment != nil {
		s.attachment.Close()
		s.attachment = nil
	}
	if s.stopTimer != nil {
		s.stopTimer.Stop()
		s.stopTimer = nil
	}
	code := exitCode
	s.exitCode = &code
	wasStopped := s.stopRequested
	restart := s.restartAfterStop
	s.restartAfterStop = false
	s.state = StateOffline
	s.stopStatsLocked()
	close(s.exited)
	if s.deleted {
		s.mu.Unlock()
		return
	}

	crashed := !wasStopped && (exitCode != 0 || oomKilled)
	switch {
	case crashed:
		s.handleCrashLocked(exitCode, oomKilled)
	case wasStopped:
		s.systemLine("Server gestoppt.")
	default:
		s.systemLine("Server hat sich beendet (Exit-Code 0).")
	}
	s.notifyLocked()
	s.mu.Unlock()
	if restart {
		if err := s.Start(); err != nil {
			s.systemLine("Neustart nicht möglich: %v", err)
		}
	}
}

func (s *Server) handleCrashLocked(exitCode int, oomKilled bool) {
	reason := fmt.Sprintf("Exit-Code %d", exitCode)
	if oomKilled {
		reason = "Arbeitsspeicher voll (OOM)"
	}
	s.crashes = append(s.crashes, s.env.Now())
	s.pruneCrashes()
	s.lastError = "Absturz: " + reason
	s.systemLine("Server abgestürzt (%s).", reason)
	s.logger().Warn("Server abgestürzt", "reason", reason, "crashes", len(s.crashes))
	crash := Crash{ExitCode: exitCode, OOMKilled: oomKilled, Crashes: len(s.crashes), At: s.env.Now().UTC()}
	if !s.cfg.CrashRestart.Enabled || s.cfg.Suspended {
		go s.reportCrash(s.uuid, crash)
		return
	}
	if len(s.crashes) > s.cfg.CrashRestart.Max {
		s.lastError = fmt.Sprintf("Absturz: %s; nach %d Abstürzen in 10 Minuten kein automatischer Neustart mehr", reason, len(s.crashes))
		s.systemLine("Zu viele Abstürze in 10 Minuten, kein automatischer Neustart.")
		go s.reportCrash(s.uuid, crash)
		return
	}
	delay := s.env.CrashBackoff[min(len(s.crashes)-1, len(s.env.CrashBackoff)-1)]
	crash.RestartIn = max(1, int(delay.Round(time.Second)/time.Second))
	go s.reportCrash(s.uuid, crash)
	s.systemLine("Automatischer Neustart in %s.", delay.Round(time.Second))
	s.crashTimer = time.AfterFunc(delay, func() {
		s.mu.Lock()
		s.crashTimer = nil
		s.mu.Unlock()
		if err := s.Start(); err != nil && !errors.Is(err, ErrRunning) {
			s.systemLine("Automatischer Neustart nicht möglich: %v", err)
		}
	})
}

// sendStopLocked führt den Stoppbefehl aus und startet die Eskalation (SIGTERM, dann SIGKILL).
func (s *Server) sendStopLocked() {
	if s.attachment == nil {
		return
	}
	name := s.containerName()
	runtime := s.env.Runtime
	stop := s.cfg.Stop
	attachment := s.attachment
	logger := s.logger()
	// Ein- und Ausgabe nie unter s.mu: readOutput braucht die Sperre, um Zeilen auszuwerten
	go func() {
		if stop.Type == "signal" {
			if err := runtime.SignalContainer(context.Background(), name, stop.Value); err != nil {
				logger.Warn("Stoppsignal nicht gesendet", "error", err)
			}
		} else if _, err := io.WriteString(attachment, stop.Value+"\n"); err != nil {
			logger.Warn("Stoppbefehl nicht gesendet", "error", err)
		}
	}()
	if s.stopTimer != nil {
		s.stopTimer.Stop()
	}
	s.stopTimer = time.AfterFunc(s.env.StopTimeout, func() {
		s.mu.Lock()
		defer s.mu.Unlock()
		if s.state != StateStopping {
			return
		}
		s.systemLine("Server reagiert nicht auf den Stoppbefehl, sende SIGTERM.")
		go func() { _ = runtime.SignalContainer(context.Background(), name, "SIGTERM") }()
		s.stopTimer = time.AfterFunc(s.env.TermTimeout, func() {
			s.mu.Lock()
			defer s.mu.Unlock()
			if s.state != StateStopping {
				return
			}
			s.systemLine("Server reagiert nicht auf SIGTERM, sende SIGKILL.")
			go func() { _ = runtime.SignalContainer(context.Background(), name, "SIGKILL") }()
		})
	})
}

// Stop hält den Server mit dem Stoppbefehl des Eggs an. Ein geplanter Neustart nach Absturz entfällt.
func (s *Server) Stop() error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.deleted {
		return ErrNotFound
	}
	if s.state == StateOffline {
		if s.crashTimer != nil {
			s.crashTimer.Stop()
			s.crashTimer = nil
			s.systemLine("Geplanter Neustart abgebrochen.")
			return nil
		}
		return ErrNotRunning
	}
	if s.state == StateStopping {
		return nil
	}
	s.state = StateStopping
	s.stopRequested = true
	s.systemLine("Server wird gestoppt …")
	s.notifyLocked()
	s.sendStopLocked()
	return nil
}

// Kill beendet den Server sofort mit SIGKILL.
func (s *Server) Kill() error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.deleted {
		return ErrNotFound
	}
	if s.crashTimer != nil {
		s.crashTimer.Stop()
		s.crashTimer = nil
	}
	if s.state == StateOffline {
		return ErrNotRunning
	}
	s.state = StateStopping
	s.stopRequested = true
	s.killRequested = true
	s.restartAfterStop = false
	s.systemLine("Server wird hart beendet (SIGKILL).")
	s.notifyLocked()
	if s.attachment != nil {
		name := s.containerName()
		go func() { _ = s.env.Runtime.SignalContainer(context.Background(), name, "SIGKILL") }()
	}
	return nil
}

// Restart stoppt den Server und startet ihn danach neu; ist er aus, wird er gestartet.
func (s *Server) Restart() error {
	s.mu.Lock()
	if s.state == StateOffline {
		s.mu.Unlock()
		return s.Start()
	}
	if s.installing {
		s.mu.Unlock()
		return ErrInstalling
	}
	s.restartAfterStop = true
	stopping := s.state == StateStopping
	s.mu.Unlock()
	if stopping {
		return nil
	}
	return s.Stop()
}

// SendCommand schreibt eine Zeile in die Konsole des Servers.
func (s *Server) SendCommand(command string) error {
	s.mu.Lock()
	attachment := s.attachment
	active := s.state == StateRunning || s.state == StateStarting
	s.mu.Unlock()
	if attachment == nil || !active {
		return ErrNotRunning
	}
	_, err := io.WriteString(attachment, strings.TrimRight(command, "\r\n")+"\n")
	return err
}

// waitOffline wartet, bis der Server aus ist.
func (s *Server) waitOffline(timeout time.Duration) bool {
	s.mu.Lock()
	exited := s.exited
	s.mu.Unlock()
	select {
	case <-exited:
		return true
	case <-time.After(timeout):
		return false
	}
}

func (s *Server) environment(cfg Config) []string {
	env := []string{
		"STARTUP=" + cfg.Startup,
		"SERVER_MEMORY=" + strconv.Itoa(cfg.Limits.Memory),
		"SERVER_IP=" + cfg.Allocations.Default.IP,
		"SERVER_PORT=" + strconv.Itoa(cfg.Allocations.Default.Port),
		"P_SERVER_UUID=" + cfg.UUID,
		"TZ=" + s.env.Timezone,
	}
	for key, value := range cfg.Environment {
		env = append(env, key+"="+value)
	}
	return env
}

// memoryWithOverhead gibt Java & Co. etwas Luft über SERVER_MEMORY, wie Wings.
func memoryWithOverhead(mib int) int64 {
	if mib <= 0 {
		return 0
	}
	factor := 1.05
	switch {
	case mib <= 2048:
		factor = 1.15
	case mib <= 4096:
		factor = 1.10
	}
	return int64(float64(mib)*factor) * 1024 * 1024
}

func (s *Server) containerSpec(cfg Config) ContainerSpec {
	memory := memoryWithOverhead(cfg.Limits.Memory)
	swap := int64(0)
	switch {
	case memory == 0:
		swap = 0
	case cfg.Limits.Swap < 0:
		swap = -1
	default:
		swap = memory + int64(cfg.Limits.Swap)*1024*1024
	}
	threads := ""
	if cfg.Limits.Threads != nil {
		threads = *cfg.Limits.Threads
	}
	return ContainerSpec{
		Name:            s.containerName(),
		Image:           cfg.Image,
		User:            fmt.Sprintf("%d:%d", s.env.ContainerUID, s.env.ContainerGID),
		Env:             s.environment(cfg),
		Hostname:        cfg.UUID[:8],
		Network:         s.env.Network,
		Mounts:          []Mount{{Source: filepath.Join(s.env.VolumesDir, cfg.UUID), Target: containerHome}},
		Ports:           cfg.Allocations.Mappings,
		Labels:          map[string]string{"gsp.server": cfg.UUID, "gsp.role": "server"},
		MemoryBytes:     memory,
		MemorySwapBytes: swap,
		NanoCPUs:        int64(cfg.Limits.CPU) * 10_000_000,
		CpusetCpus:      threads,
		BlkioWeight:     uint16(cfg.Limits.IO),
		OOMKillDisable:  !cfg.Limits.OOMKiller,
		PidsLimit:       s.env.PidsLimit,
		ReadOnlyRootfs:  true,
		Tmpfs:           map[string]string{"/tmp": fmt.Sprintf("rw,exec,nosuid,size=%dM", s.env.TmpfsSizeMB)},
		CapDrop:         serverCapDrop,
		NoNewPrivileges: true,
	}
}

// serverCapDrop entzieht Game-Servern alle Rechte, die sie als unprivilegierter Nutzer nicht brauchen.
var serverCapDrop = []string{
	"SETPCAP", "MKNOD", "AUDIT_WRITE", "NET_RAW", "DAC_OVERRIDE", "FOWNER", "FSETID",
	"NET_BIND_SERVICE", "SYS_CHROOT", "SETFCAP", "SETUID", "SETGID", "KILL",
}

// installerCapDrop: Install-Skripte laufen als root, installieren Pakete und setzen Dateirechte;
// DAC_OVERRIDE, FOWNER, CHOWN, SETUID/SETGID (für apt) bleiben dafür erhalten.
var installerCapDrop = []string{"SETPCAP", "MKNOD", "AUDIT_WRITE", "NET_RAW", "SYS_CHROOT", "SETFCAP"}

// prepareVolume legt das Server-Verzeichnis an und gibt es dem Container-Nutzer.
func (s *Server) prepareVolume() error {
	dir := s.VolumePath()
	if err := os.MkdirAll(dir, 0o750); err != nil {
		return err
	}
	return os.Lchown(dir, s.env.ContainerUID, s.env.ContainerGID)
}

func (s *Server) applyConfigFiles(cfg Config, gateway string) error {
	if len(cfg.ConfigFiles) == 0 {
		return nil
	}
	root, err := os.OpenRoot(s.VolumePath())
	if err != nil {
		return err
	}
	defer root.Close()
	resolve := placeholderResolver(cfg, gateway)
	return configfiles.Apply(root, cfg.ConfigFiles, resolve, configfiles.Owner{UID: s.env.ContainerUID, GID: s.env.ContainerGID})
}

// placeholderResolver ersetzt die Platzhalter aus Pterodactyl-Eggs in Werten von Konfigurationsdateien.
func placeholderResolver(cfg Config, gateway string) func(string) string {
	values := map[string]string{
		"server.allocations.default.ip":   cfg.Allocations.Default.IP,
		"server.allocations.default.port": strconv.Itoa(cfg.Allocations.Default.Port),
		"server.build.default.ip":         cfg.Allocations.Default.IP,
		"server.build.default.port":       strconv.Itoa(cfg.Allocations.Default.Port),
		"server.build.memory":             strconv.Itoa(cfg.Limits.Memory),
		"server.build.disk":               strconv.Itoa(cfg.Limits.Disk),
		"server.uuid":                     cfg.UUID,
		"config.docker.interface":         gateway,
	}
	env := map[string]string{
		"SERVER_MEMORY": strconv.Itoa(cfg.Limits.Memory),
		"SERVER_IP":     cfg.Allocations.Default.IP,
		"SERVER_PORT":   strconv.Itoa(cfg.Allocations.Default.Port),
	}
	for key, value := range cfg.Environment {
		env[key] = value
	}
	return func(text string) string {
		var out strings.Builder
		for {
			start := strings.Index(text, "{{")
			if start < 0 {
				out.WriteString(text)
				return out.String()
			}
			end := strings.Index(text[start:], "}}")
			if end < 0 {
				out.WriteString(text)
				return out.String()
			}
			out.WriteString(text[:start])
			key := strings.TrimSpace(text[start+2 : start+end])
			replacement, ok := values[key]
			if !ok {
				for _, prefix := range []string{"server.build.env.", "server.environment.", "env."} {
					if name, found := strings.CutPrefix(key, prefix); found {
						replacement, ok = env[name]
						break
					}
				}
			}
			if ok {
				out.WriteString(replacement)
			} else {
				out.WriteString(text[start : start+end+2])
			}
			text = text[start+end+2:]
		}
	}
}
