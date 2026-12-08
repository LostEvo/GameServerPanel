package server

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"
)

// DiskInterval: so oft misst der Daemon den Speicherplatz jedes Servers.
const DiskInterval = 60 * time.Second

// ConfigSource liefert alle Server-Konfigurationen dieser Node vom Panel.
type ConfigSource interface {
	Servers(ctx context.Context) ([]json.RawMessage, error)
}

// Manager hält alle Server dieser Node und ihre gespeicherten Konfigurationen.
type Manager struct {
	env        *Env
	configsDir string

	mu      sync.RWMutex
	servers map[string]*Server
}

// NewManager erzeugt den Manager; configsDir enthält <uuid>.json je Server.
func NewManager(env *Env, configsDir string) *Manager {
	if env.Now == nil {
		env.Now = time.Now
	}
	if len(env.CrashBackoff) == 0 {
		env.CrashBackoff = []time.Duration{10 * time.Second, 30 * time.Second, 60 * time.Second}
	}
	if env.Location == nil {
		env.Location = time.UTC
	}
	if env.LogRetentionDays <= 0 {
		env.LogRetentionDays = 14
	}
	return &Manager{env: env, configsDir: configsDir, servers: map[string]*Server{}}
}

// LoadFromDisk liest die gespeicherten Konfigurationen. Unlesbare Dateien werden übersprungen und gemeldet.
func (m *Manager) LoadFromDisk() error {
	entries, err := os.ReadDir(m.configsDir)
	if err != nil {
		return err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	for _, entry := range entries {
		name := entry.Name()
		if entry.IsDir() || !strings.HasSuffix(name, ".json") {
			continue
		}
		data, err := os.ReadFile(filepath.Join(m.configsDir, name))
		if err != nil {
			m.env.Logger.Warn("Server-Konfiguration nicht lesbar", "file", name, "error", err)
			continue
		}
		cfg, err := ParseConfig(data)
		if err != nil || cfg.UUID+".json" != name {
			m.env.Logger.Warn("Server-Konfiguration ungültig, übersprungen", "file", name, "error", err)
			continue
		}
		m.servers[cfg.UUID] = newServer(m.env, cfg)
	}
	return nil
}

// SyncFromPanel übernimmt die Konfigurationen vom Panel. Server, die das Panel nicht mehr kennt, bleiben
// erhalten: Löschen geschieht nur ausdrücklich über DELETE, damit ein Fehler im Panel keine Daten vernichtet.
func (m *Manager) SyncFromPanel(ctx context.Context, source ConfigSource) (int, error) {
	configs, err := source.Servers(ctx)
	if err != nil {
		return 0, err
	}
	synced := 0
	var errs []error
	for _, raw := range configs {
		cfg, err := ParseConfig(raw)
		if err != nil {
			errs = append(errs, err)
			continue
		}
		if _, err := m.Put(cfg); err != nil {
			errs = append(errs, fmt.Errorf("%s: %w", cfg.UUID, err))
			continue
		}
		synced++
	}
	return synced, errors.Join(errs...)
}

// Recover gleicht den Zustand nach einem Start des Daemons mit Docker ab: laufende Container werden
// wieder verbunden, liegengebliebene Installationen als fehlgeschlagen gemeldet.
func (m *Manager) Recover(ctx context.Context) {
	for _, server := range m.List() {
		logger := server.logger()
		if pending, reinstall := server.pendingInstall(); pending {
			logger.Warn("Installation wurde durch einen Neustart des Daemons unterbrochen")
			_ = m.env.Runtime.RemoveContainer(ctx, server.installerName())
			_ = os.RemoveAll(server.installDirectory())
			server.installLine("Installation wurde durch einen Neustart des Daemons unterbrochen.")
			server.mu.Lock()
			server.lastError = "Installation wurde durch einen Neustart des Daemons unterbrochen"
			server.mu.Unlock()
			go server.reportInstall(server.UUID(), false, reinstall)
		}
		state, err := m.env.Runtime.InspectContainer(ctx, server.containerName())
		if err != nil {
			logger.Warn("Container nicht prüfbar", "error", err)
			continue
		}
		if state.Running {
			if err := server.attach(ctx, state.StartedAt); err != nil {
				logger.Warn("Laufender Container nicht verbunden", "error", err)
			} else {
				logger.Info("Laufenden Server wieder verbunden")
			}
		}
	}
}

// Get liefert einen Server oder ErrNotFound.
func (m *Manager) Get(uuid string) (*Server, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()
	server, ok := m.servers[uuid]
	if !ok {
		return nil, ErrNotFound
	}
	return server, nil
}

// List liefert alle Server, nach UUID sortiert.
func (m *Manager) List() []*Server {
	m.mu.RLock()
	servers := make([]*Server, 0, len(m.servers))
	for _, server := range m.servers {
		servers = append(servers, server)
	}
	m.mu.RUnlock()
	slices.SortFunc(servers, func(a, b *Server) int { return strings.Compare(a.UUID(), b.UUID()) })
	return servers
}

// Put speichert eine Konfiguration und legt den Server an, falls er neu ist. created meldet einen neuen Server.
func (m *Manager) Put(cfg Config) (created bool, err error) {
	if err := cfg.Validate(); err != nil {
		return false, err
	}
	data, err := json.MarshalIndent(cfg, "", "  ")
	if err != nil {
		return false, err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if err := writeFileAtomic(filepath.Join(m.configsDir, cfg.UUID+".json"), data, 0o600); err != nil {
		return false, err
	}
	if existing, ok := m.servers[cfg.UUID]; ok {
		go existing.update(cfg)
		return false, nil
	}
	m.servers[cfg.UUID] = newServer(m.env, cfg)
	return true, nil
}

// Delete beendet den Server und entfernt Container, Dateien, Logs und Konfiguration.
func (m *Manager) Delete(ctx context.Context, uuid string) error {
	m.mu.Lock()
	server, ok := m.servers[uuid]
	if !ok {
		m.mu.Unlock()
		return ErrNotFound
	}
	// Während eines Umzugs gehören die Dateien halb hierhin, halb nach Pelican: nicht löschen.
	// deleted wird in derselben Sperre gesetzt, damit BeginImport danach sicher scheitert.
	server.mu.Lock()
	if server.importing {
		server.mu.Unlock()
		m.mu.Unlock()
		return ErrImporting
	}
	if server.restoring {
		server.mu.Unlock()
		m.mu.Unlock()
		return ErrRestoring
	}
	// Ein Transfer muss vorher beendet werden (transfer.Manager.Release), sonst fehlen Dateien hier oder dort.
	if server.transferring {
		server.mu.Unlock()
		m.mu.Unlock()
		return ErrTransferring
	}
	server.deleted = true
	server.mu.Unlock()
	delete(m.servers, uuid)
	m.mu.Unlock()

	server.mu.Lock()
	server.deleted = true
	if server.crashTimer != nil {
		server.crashTimer.Stop()
		server.crashTimer = nil
	}
	if server.stopTimer != nil {
		server.stopTimer.Stop()
		server.stopTimer = nil
	}
	server.stopStatsLocked()
	server.mu.Unlock()
	server.events.shutdown(Event{Type: EventDeleted})
	server.cancelInstall()
	server.files.Close()

	var errs []error
	for _, name := range []string{server.containerName(), server.installerName()} {
		if err := m.env.Runtime.RemoveContainer(ctx, name); err != nil {
			errs = append(errs, fmt.Errorf("Container %s nicht entfernt: %w", name, err))
		}
	}
	server.waitOffline(10 * time.Second)
	server.log.close()
	for _, path := range []string{
		server.VolumePath(),
		filepath.Join(m.env.LogsDir, uuid),
		server.installDirectory(),
		filepath.Join(m.configsDir, uuid+".json"),
	} {
		if path == "" {
			continue
		}
		if err := os.RemoveAll(path); err != nil {
			errs = append(errs, err)
		}
	}
	if m.env.GitStateDir != "" {
		if err := os.Remove(server.gitStatePath()); err != nil && !errors.Is(err, os.ErrNotExist) {
			errs = append(errs, err)
		}
	}
	return errors.Join(errs...)
}

// RunDiskMonitor misst regelmäßig den Speicherplatz und stoppt Server, die ihr Limit überschreiten.
func (m *Manager) RunDiskMonitor(ctx context.Context) {
	ticker := time.NewTicker(DiskInterval)
	defer ticker.Stop()
	m.measureDisks(ctx)
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			m.measureDisks(ctx)
		}
	}
}

func (m *Manager) measureDisks(ctx context.Context) {
	for _, server := range m.List() {
		if ctx.Err() != nil {
			return
		}
		size, err := directorySize(ctx, server.VolumePath())
		if err != nil {
			server.logger().Warn("Speicherplatz nicht messbar", "error", err)
			continue
		}
		server.mu.Lock()
		server.diskBytes = size
		limit := server.diskLimitBytes()
		exceeded := limit > 0 && size > limit && (server.state == StateRunning || server.state == StateStarting)
		server.mu.Unlock()
		if exceeded {
			server.systemLine("Speicherplatz überschritten (%d MiB von %d MiB), Server wird gestoppt.", size/1024/1024, limit/1024/1024)
			_ = server.Stop()
		}
	}
}

// directorySize summiert die belegten Blöcke aller Dateien; Hardlinks werden einmal gezählt.
func directorySize(ctx context.Context, root string) (int64, error) {
	var total int64
	seen := map[uint64]bool{}
	err := filepath.WalkDir(root, func(path string, entry fs.DirEntry, err error) error {
		if err != nil {
			if errors.Is(err, fs.ErrNotExist) {
				return nil
			}
			return err
		}
		if ctx.Err() != nil {
			return ctx.Err()
		}
		info, err := entry.Info()
		if err != nil {
			if errors.Is(err, fs.ErrNotExist) {
				return nil
			}
			return err
		}
		size, inode, links := fileUsage(info)
		if links > 1 {
			if seen[inode] {
				return nil
			}
			seen[inode] = true
		}
		total += size
		return nil
	})
	return total, err
}

// MetricsSince liefert die Minutenwerte aller Server nach since; Server ohne Werte fehlen.
func (m *Manager) MetricsSince(since time.Time) map[string][]MetricSample {
	result := map[string][]MetricSample{}
	for _, server := range m.List() {
		if samples := server.Metrics(since); len(samples) > 0 {
			result[server.UUID()] = samples
		}
	}
	return result
}

// RunMetrics schließt zu jeder vollen Minute die Minutenwerte aller Server ab.
func (m *Manager) RunMetrics(ctx context.Context) {
	for {
		now := m.env.Now()
		next := now.Truncate(time.Minute).Add(time.Minute)
		timer := time.NewTimer(next.Sub(now))
		select {
		case <-ctx.Done():
			timer.Stop()
			return
		case <-timer.C:
		}
		minute := next.Add(-time.Minute)
		for _, server := range m.List() {
			server.metrics.flush(minute)
		}
	}
}

// logMaintenanceInterval: so oft werden alte Konsolen-Logs komprimiert und gelöscht.
const logMaintenanceInterval = time.Hour

// RunLogMaintenance komprimiert und löscht alte Konsolen-Logs, beim Start und danach stündlich.
func (m *Manager) RunLogMaintenance(ctx context.Context) {
	ticker := time.NewTicker(logMaintenanceInterval)
	defer ticker.Stop()
	for {
		m.MaintainLogs()
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}

// MaintainLogs führt die Log-Wartung einmal für alle Server aus.
func (m *Manager) MaintainLogs() {
	for _, server := range m.List() {
		if err := maintainLogs(server.logDirectory(), server.log.today(), m.env.LogRetentionDays, m.env.Location); err != nil {
			server.logger().Warn("Konsolen-Logs nicht aufgeräumt", "error", err)
		}
	}
}

// Shutdown hält beim Beenden des Daemons keine Server an: sie laufen weiter und werden beim nächsten
// Start wieder verbunden. Geplante Neustarts entfallen; eine laufende Installation meldet Recover beim
// nächsten Start als fehlgeschlagen.
func (m *Manager) Shutdown() {
	for _, server := range m.List() {
		server.mu.Lock()
		if server.crashTimer != nil {
			server.crashTimer.Stop()
			server.crashTimer = nil
		}
		if server.statsCancel != nil {
			server.statsCancel()
			server.statsCancel = nil
		}
		server.mu.Unlock()
		server.events.shutdown(Event{Type: EventStatus, Status: server.Snapshot()})
		server.files.Close()
		server.log.close()
	}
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
