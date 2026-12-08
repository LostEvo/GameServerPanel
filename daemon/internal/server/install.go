package server

import (
	"bufio"
	"context"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"time"
)

const (
	installTimeout     = 2 * time.Hour
	installMountServer = "/mnt/server"
	installMountScript = "/mnt/install"
	installScriptName  = "install.sh"
	installMarkerName  = "pending"
	reportAttempts     = 5
)

// Install führt das Install-Skript des Eggs in einem eigenen Container aus. Ein laufender Server wird
// vorher gestoppt. Das Ergebnis meldet der Daemon an das Panel.
func (s *Server) Install(reinstall bool) error {
	s.mu.Lock()
	switch {
	case s.deleted:
		s.mu.Unlock()
		return ErrNotFound
	case s.installing:
		s.mu.Unlock()
		return ErrInstalling
	case s.importing:
		s.mu.Unlock()
		return ErrImporting
	case s.restoring:
		s.mu.Unlock()
		return ErrRestoring
	case s.transferring:
		s.mu.Unlock()
		return ErrTransferring
	}
	if s.crashTimer != nil {
		s.crashTimer.Stop()
		s.crashTimer = nil
	}
	s.installing = true
	s.notifyLocked()
	running := s.state != StateOffline
	ctx, cancel := context.WithTimeout(context.Background(), installTimeout)
	s.installCancel = cancel
	cfg := s.cfg
	s.mu.Unlock()

	s.outputMu.Lock()
	s.installLog.reset()
	s.outputMu.Unlock()
	if err := s.writeInstallFiles(cfg, reinstall); err != nil {
		s.finishInstall(cancel, false, reinstall, fmt.Errorf("Install-Skript nicht geschrieben: %w", err))
		return err
	}
	go func() {
		if running {
			s.installLine("Server läuft, wird vor der Installation gestoppt …")
			if err := s.Stop(); err != nil && !errors.Is(err, ErrNotRunning) {
				s.installLine("Stoppen fehlgeschlagen: %v", err)
			}
			if !s.waitOffline(s.env.StopTimeout + s.env.TermTimeout + 30*time.Second) {
				s.finishInstall(cancel, false, reinstall, errors.New("Server ließ sich nicht stoppen"))
				return
			}
		}
		err := s.runInstaller(ctx, cfg)
		s.finishInstall(cancel, err == nil, reinstall, err)
	}()
	return nil
}

func (s *Server) installDirectory() string {
	return filepath.Join(s.env.InstallDir, s.UUID())
}

func (s *Server) installLogPath() string {
	return filepath.Join(s.env.LogsDir, s.UUID(), "install.log")
}

// writeInstallFiles legt Skript und Merker an. Der Merker zeigt nach einem Neustart des Daemons, dass
// eine Installation unterbrochen wurde, und enthält, ob es eine Neuinstallation war.
func (s *Server) writeInstallFiles(cfg Config, reinstall bool) error {
	dir := s.installDirectory()
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	script := strings.ReplaceAll(cfg.Install.Script, "\r\n", "\n")
	if err := os.WriteFile(filepath.Join(dir, installScriptName), []byte(script), 0o700); err != nil {
		return err
	}
	marker := "install"
	if reinstall {
		marker = "reinstall"
	}
	return os.WriteFile(filepath.Join(dir, installMarkerName), []byte(marker), 0o600)
}

// pendingInstall meldet, ob eine Installation beim letzten Lauf des Daemons nicht fertig wurde.
func (s *Server) pendingInstall() (pending, reinstall bool) {
	data, err := os.ReadFile(filepath.Join(s.installDirectory(), installMarkerName))
	if err != nil {
		return false, false
	}
	return true, strings.TrimSpace(string(data)) == "reinstall"
}

func (s *Server) installLine(format string, args ...any) {
	s.addInstall(systemPrefix + fmt.Sprintf(format, args...))
}

// installLogPrefix kennzeichnet Zeilen der Installation im Konsolen-Log.
const installLogPrefix = "[Installation] "

// addInstall nimmt eine Zeile der Installation auf: Verlauf, Konsolen-Log und Abonnenten.
func (s *Server) addInstall(line string) {
	s.outputMu.Lock()
	s.installLog.add(line)
	s.events.publish(Event{Type: EventInstall, Line: line})
	s.outputMu.Unlock()
	s.log.write(installLogPrefix + line)
}

func (s *Server) runInstaller(ctx context.Context, cfg Config) error {
	runtime := s.env.Runtime
	if err := s.prepareVolume(); err != nil {
		return fmt.Errorf("Server-Verzeichnis nicht nutzbar: %w", err)
	}
	logFile, err := s.openInstallLog()
	if err != nil {
		return fmt.Errorf("Install-Log nicht geöffnet: %w", err)
	}
	defer logFile.Close()
	logLine := func(line string) {
		s.addInstall(line)
		_, _ = io.WriteString(logFile, line+"\n")
	}
	logLine(systemPrefix + "Lade Install-Image " + cfg.Install.Image + " …")
	if err := runtime.PullImage(ctx, cfg.Install.Image, func(line string) { logLine(systemPrefix + line) }); err != nil {
		return fmt.Errorf("Install-Image nicht verfügbar: %w", err)
	}
	if _, err := runtime.EnsureNetwork(ctx, s.env.Network); err != nil {
		return fmt.Errorf("Netzwerk nicht verfügbar: %w", err)
	}
	name := s.installerName()
	if err := runtime.CreateContainer(ctx, s.installerSpec(cfg)); err != nil {
		return fmt.Errorf("Install-Container nicht erstellt: %w", err)
	}
	defer func() {
		removeCtx, cancel := context.WithTimeout(context.Background(), time.Minute)
		defer cancel()
		_ = runtime.RemoveContainer(removeCtx, name)
	}()
	attachment, err := runtime.AttachContainer(ctx, name)
	if err != nil {
		return fmt.Errorf("Install-Ausgabe nicht verbunden: %w", err)
	}
	defer attachment.Close()
	if err := runtime.StartContainer(ctx, name); err != nil {
		return fmt.Errorf("Install-Container nicht gestartet: %w", err)
	}
	logLine(systemPrefix + "Install-Skript läuft …")
	output := make(chan struct{})
	go func() {
		defer close(output)
		scanner := bufio.NewScanner(attachment)
		scanner.Buffer(make([]byte, 64*1024), 1024*1024)
		for scanner.Scan() {
			logLine(sanitizeLine(strings.TrimRight(scanner.Text(), "\r")))
		}
	}()
	exitCode, _, waitErr := runtime.WaitContainer(ctx, name)
	if ctx.Err() != nil {
		_ = runtime.SignalContainer(context.Background(), name, "SIGKILL")
		<-output
		if errors.Is(ctx.Err(), context.DeadlineExceeded) {
			return errors.New("Installation hat das Zeitlimit überschritten")
		}
		return errors.New("Installation abgebrochen")
	}
	select {
	case <-output:
	case <-time.After(5 * time.Second):
	}
	if waitErr != nil {
		return fmt.Errorf("Warten auf Install-Container fehlgeschlagen: %w", waitErr)
	}
	if exitCode != 0 {
		return fmt.Errorf("Install-Skript endete mit Exit-Code %d", exitCode)
	}
	if err := chownTree(s.VolumePath(), s.env.ContainerUID, s.env.ContainerGID); err != nil {
		return fmt.Errorf("Dateirechte nicht gesetzt: %w", err)
	}
	logLine(systemPrefix + "Installation erfolgreich abgeschlossen.")
	return nil
}

func (s *Server) openInstallLog() (*os.File, error) {
	path := s.installLogPath()
	if err := os.MkdirAll(filepath.Dir(path), 0o750); err != nil {
		return nil, err
	}
	return os.OpenFile(path, os.O_CREATE|os.O_TRUNC|os.O_WRONLY, 0o640)
}

func (s *Server) installerSpec(cfg Config) ContainerSpec {
	memory := int64(cfg.Limits.Memory) * 1024 * 1024
	if minimum := s.env.InstallerMemory; memory == 0 || memory < minimum {
		memory = minimum
	}
	entrypoint := cfg.Install.Entrypoint
	if entrypoint == "" {
		entrypoint = "bash"
	}
	env := s.environment(cfg)
	return ContainerSpec{
		Name:       s.installerName(),
		Image:      cfg.Install.Image,
		User:       "0:0",
		Entrypoint: []string{entrypoint},
		Cmd:        []string{installMountScript + "/" + installScriptName},
		Env:        env,
		Hostname:   "installer",
		Network:    s.env.Network,
		Mounts: []Mount{
			{Source: s.VolumePath(), Target: installMountServer},
			{Source: s.installDirectory(), Target: installMountScript, ReadOnly: true},
		},
		Labels:          map[string]string{"gsp.server": cfg.UUID, "gsp.role": "installer"},
		MemoryBytes:     memory,
		MemorySwapBytes: memory,
		NanoCPUs:        int64(cfg.Limits.CPU) * 10_000_000,
		CpusetCpus:      derefString(cfg.Limits.Threads),
		BlkioWeight:     uint16(cfg.Limits.IO),
		PidsLimit:       s.env.PidsLimit,
		Tmpfs:           map[string]string{"/tmp": fmt.Sprintf("rw,exec,nosuid,size=%dM", s.env.TmpfsSizeMB)},
		CapDrop:         installerCapDrop,
		NoNewPrivileges: true,
	}
}

func derefString(value *string) string {
	if value == nil {
		return ""
	}
	return *value
}

// finishInstall räumt auf, setzt den Zustand zurück und meldet das Ergebnis dem Panel.
func (s *Server) finishInstall(cancel context.CancelFunc, successful, reinstall bool, failure error) {
	cancel()
	if failure != nil {
		s.installLine("Installation fehlgeschlagen: %v", failure)
		s.logger().Warn("Installation fehlgeschlagen", "error", failure)
	}
	_ = os.RemoveAll(s.installDirectory())
	s.mu.Lock()
	s.installing = false
	s.installCancel = nil
	deleted := s.deleted
	if failure != nil {
		s.lastError = truncate("Installation fehlgeschlagen: "+failure.Error(), 500)
	} else {
		s.lastError = ""
	}
	uuid := s.cfg.UUID
	s.notifyLocked()
	s.mu.Unlock()
	if deleted {
		return
	}
	go s.reportInstall(uuid, successful, reinstall)
}

func (s *Server) reportInstall(uuid string, successful, reinstall bool) {
	if s.env.Reporter == nil {
		return
	}
	delay := 2 * time.Second
	for attempt := 1; attempt <= reportAttempts; attempt++ {
		ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
		err := s.env.Reporter.ReportInstall(ctx, uuid, successful, reinstall)
		cancel()
		if err == nil {
			return
		}
		s.logger().Warn("Install-Ergebnis nicht gemeldet", "attempt", attempt, "error", err)
		if attempt < reportAttempts {
			time.Sleep(delay)
			delay *= 2
		}
	}
}

// reportCrash meldet einen Absturz mit Wiederholungen; das Panel ist eventuell kurz nicht erreichbar.
func (s *Server) reportCrash(uuid string, crash Crash) {
	if s.env.Reporter == nil {
		return
	}
	delay := 2 * time.Second
	for attempt := 1; attempt <= reportAttempts; attempt++ {
		ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
		err := s.env.Reporter.ReportCrash(ctx, uuid, crash)
		cancel()
		if err == nil {
			return
		}
		s.logger().Warn("Absturz nicht gemeldet", "attempt", attempt, "error", err)
		if attempt < reportAttempts {
			time.Sleep(delay)
			delay *= 2
		}
	}
}

// CancelInstall bricht eine laufende Installation ab.
func (s *Server) cancelInstall() {
	s.mu.Lock()
	cancel := s.installCancel
	s.mu.Unlock()
	if cancel != nil {
		cancel()
	}
}

// chownTree gibt alle Dateien unter root dem Container-Nutzer. Symlinks werden selbst umgestellt,
// ihr Ziel nicht.
func chownTree(root string, uid, gid int) error {
	return filepath.WalkDir(root, func(path string, _ fs.DirEntry, err error) error {
		if err != nil {
			if errors.Is(err, fs.ErrNotExist) {
				return nil
			}
			return err
		}
		return os.Lchown(path, uid, gid)
	})
}
