// gsp-daemon läuft auf jeder Node, steuert dort Docker und liefert dem Panel Systeminfos und Messwerte.
package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"log/slog"
	"net"
	"os"
	"os/signal"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/lostevo/gameserverpanel/daemon/internal/activity"
	"github.com/lostevo/gameserverpanel/daemon/internal/api"
	"github.com/lostevo/gameserverpanel/daemon/internal/backup"
	"github.com/lostevo/gameserverpanel/daemon/internal/config"
	"github.com/lostevo/gameserverpanel/daemon/internal/docker"
	"github.com/lostevo/gameserverpanel/daemon/internal/files"
	"github.com/lostevo/gameserverpanel/daemon/internal/gitsync"
	"github.com/lostevo/gameserverpanel/daemon/internal/host"
	"github.com/lostevo/gameserverpanel/daemon/internal/metrics"
	"github.com/lostevo/gameserverpanel/daemon/internal/panel"
	"github.com/lostevo/gameserverpanel/daemon/internal/pelican"
	"github.com/lostevo/gameserverpanel/daemon/internal/selfupdate"
	"github.com/lostevo/gameserverpanel/daemon/internal/server"
	"github.com/lostevo/gameserverpanel/daemon/internal/sftpd"
	"github.com/lostevo/gameserverpanel/daemon/internal/token"
	"github.com/lostevo/gameserverpanel/daemon/internal/transfer"
	"github.com/lostevo/gameserverpanel/daemon/internal/version"
)

// metricsSaveInterval: so viel Messverlauf geht bei einem Absturz höchstens verloren.
const metricsSaveInterval = 10 * time.Minute

// termTimeout: Wartezeit nach SIGTERM, bevor ein Server mit SIGKILL beendet wird.
const termTimeout = 30 * time.Second

const usage = `Aufruf: gsp-daemon [Optionen] [Befehl]

Befehle:
  run            Daemon starten (Standard)
  check-config   Konfiguration prüfen und beenden
  apply-update   Vom Panel vorbereitetes Update installieren (gsp-daemon-update.service, als root)
  version        Version ausgeben

Optionen:
`

func main() {
	flags := flag.NewFlagSet("gsp-daemon", flag.ExitOnError)
	configPath := flags.String("config", config.DefaultPath, "Pfad der Konfigurationsdatei")
	logLevel := flags.String("log-level", "info", "Protokollstufe: debug, info, warn, error")
	flags.Usage = func() {
		fmt.Fprint(flags.Output(), usage)
		flags.PrintDefaults()
	}
	_ = flags.Parse(os.Args[1:])

	command := "run"
	if flags.NArg() > 0 {
		command = flags.Arg(0)
	}
	if flags.NArg() > 1 {
		flags.Usage()
		os.Exit(2)
	}

	switch command {
	case "version":
		fmt.Printf("gsp-daemon %s (API-Version %d)\n", version.String(), version.APIVersion)
	case "check-config":
		cfg, warnings, err := config.Load(*configPath)
		if err != nil {
			fmt.Fprintln(os.Stderr, err)
			os.Exit(1)
		}
		for _, warning := range warnings {
			fmt.Fprintln(os.Stderr, "Warnung:", warning)
		}
		fmt.Printf("Konfiguration in Ordnung: API %s (TLS %s), SFTP-Port %d, Daten in %s\n",
			cfg.Address(), cfg.API.TLS.Mode, cfg.SFTP.Port, cfg.System.DataDirectory)
	case "apply-update":
		cfg, _, err := config.Load(*configPath)
		if err != nil {
			fmt.Fprintln(os.Stderr, err)
			os.Exit(1)
		}
		executable, err := os.Executable()
		if err != nil {
			fmt.Fprintln(os.Stderr, err)
			os.Exit(1)
		}
		ctx, cancel := context.WithTimeout(context.Background(), 4*time.Minute)
		err = selfupdate.Apply(ctx, selfupdate.ApplyOptions{
			Dir:        cfg.UpdateDirectory(),
			ConfigPath: *configPath,
			BinaryPath: executable,
			UnitPath:   "/etc/systemd/system/gsp-daemon.service",
			Service:    "gsp-daemon",
			Settle:     5 * time.Second,
		})
		cancel()
		if err != nil {
			fmt.Fprintln(os.Stderr, "Update fehlgeschlagen:", err)
			os.Exit(1)
		}
	case "run":
		logger, err := newLogger(*logLevel)
		if err != nil {
			fmt.Fprintln(os.Stderr, err)
			os.Exit(2)
		}
		if err := run(*configPath, logger); err != nil {
			logger.Error("Daemon beendet mit Fehler", "error", err)
			os.Exit(1)
		}
	default:
		fmt.Fprintf(os.Stderr, "Unbekannter Befehl %q\n\n", command)
		flags.Usage()
		os.Exit(2)
	}
}

func newLogger(level string) (*slog.Logger, error) {
	var parsed slog.Level
	if err := parsed.UnmarshalText([]byte(strings.ToUpper(level))); err != nil {
		return nil, fmt.Errorf("unbekannte Protokollstufe %q", level)
	}
	return slog.New(slog.NewJSONHandler(os.Stdout, &slog.HandlerOptions{Level: parsed})), nil
}

func run(configPath string, logger *slog.Logger) error {
	cfg, warnings, err := config.Load(configPath)
	if err != nil {
		return err
	}
	for _, warning := range warnings {
		logger.Warn(warning)
	}
	if err := cfg.EnsureDirectories(); err != nil {
		return err
	}
	logger.Info("Daemon startet", "version", version.String(), "apiVersion", version.APIVersion, "node", cfg.UUID)

	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()

	dockerClient, err := docker.New(cfg.Docker.Socket)
	if err != nil {
		return err
	}
	defer dockerClient.Close()
	if status, err := dockerClient.Status(ctx); err != nil {
		logger.Warn("Docker nicht erreichbar; Server lassen sich erst starten, wenn Docker läuft",
			"socket", cfg.Docker.Socket, "error", err)
	} else {
		logger.Info("Docker verbunden", "version", status.Version, "containers", status.ContainersTotal)
	}

	panelClient, err := panel.New(cfg.PanelURL, cfg.TokenID, cfg.Token, version.String())
	if err != nil {
		return err
	}
	location, err := time.LoadLocation(cfg.System.Timezone)
	if err != nil {
		return fmt.Errorf("Zeitzone %s: %w", cfg.System.Timezone, err)
	}
	manager := server.NewManager(&server.Env{
		Runtime:          dockerClient.Runtime(),
		Reporter:         panelClient,
		Logger:           logger,
		VolumesDir:       cfg.VolumesDirectory(),
		LogsDir:          cfg.LogsDirectory(),
		InstallDir:       cfg.InstallDirectory(),
		Network:          cfg.Docker.Network,
		ContainerUID:     cfg.System.ContainerUID,
		ContainerGID:     cfg.System.ContainerGID,
		Timezone:         cfg.System.Timezone,
		PidsLimit:        int64(cfg.Docker.PidsLimit),
		TmpfsSizeMB:      cfg.Docker.TmpfsSizeMB,
		InstallerMemory:  int64(cfg.Docker.InstallerMemoryMB) * 1024 * 1024,
		StopTimeout:      time.Duration(cfg.System.StopTimeoutSeconds) * time.Second,
		TermTimeout:      termTimeout,
		Location:         location,
		LogRetentionDays: cfg.System.LogRetentionDays,
		Git:              gitsync.New("gsp-daemon/" + version.String()),
		GitStateDir:      cfg.GitDirectory(),
		FilePull: files.PullOptions{
			MaxBytes:  int64(cfg.API.UploadLimitMB) << 20,
			UserAgent: "gsp-daemon/" + version.String(),
		},
	}, cfg.ServersDirectory())
	if err := manager.LoadFromDisk(); err != nil {
		return fmt.Errorf("gespeicherte Server nicht lesbar: %w", err)
	}
	syncCtx, cancelSync := context.WithTimeout(ctx, 30*time.Second)
	synced, syncErr := manager.SyncFromPanel(syncCtx, panelClient)
	cancelSync()
	if syncErr != nil {
		logger.Warn("Server-Konfigurationen nicht (vollständig) vom Panel geladen, nutze gespeicherte Kopien",
			"synced", synced, "error", syncErr)
	} else {
		logger.Info("Server-Konfigurationen vom Panel geladen", "servers", synced)
	}
	verifier := token.NewVerifier(cfg.UUID, panelClient.Keys, time.Now)
	keysCtx, cancelKeys := context.WithTimeout(ctx, 15*time.Second)
	if err := verifier.Refresh(keysCtx); err != nil {
		logger.Warn("Schlüssel für die Konsole nicht vom Panel geladen; neuer Versuch bei der ersten Verbindung", "error", err)
	}
	cancelKeys()
	activityQueue := activity.NewQueue(panelClient, logger)

	recoverCtx, cancelRecover := context.WithTimeout(ctx, time.Minute)
	manager.Recover(recoverCtx)
	cancelRecover()
	defer manager.Shutdown()

	h := host.Default()
	buffer := metrics.NewBuffer()
	if loaded, err := buffer.Load(cfg.MetricsFile(), time.Now()); err != nil {
		logger.Warn("Gespeicherter Messverlauf nicht lesbar, beginne leer", "error", err)
	} else if loaded > 0 {
		logger.Info("Messverlauf geladen", "samples", loaded)
	}
	saveMetrics := func() {
		if err := buffer.Save(cfg.MetricsFile()); err != nil {
			logger.Error("Messverlauf nicht gespeichert", "error", err)
		}
	}

	var background sync.WaitGroup
	collector := metrics.NewCollector(h, cfg.System.DataDirectory, buffer, logger)
	background.Go(func() { collector.Run(ctx) })
	background.Go(func() { manager.RunDiskMonitor(ctx) })
	background.Go(func() { manager.RunMetrics(ctx) })
	background.Go(func() { manager.RunLogMaintenance(ctx) })
	background.Go(func() { activityQueue.Run(ctx) })
	background.Go(func() {
		ticker := time.NewTicker(metricsSaveInterval)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				saveMetrics()
			}
		}
	})

	sftpServer, err := sftpd.New(sftpd.Options{
		Address:     cfg.SFTPAddress(),
		HostKeyPath: cfg.SFTPHostKeyFile(),
		Auth:        panelClient,
		Servers:     manager,
		Activity:    activityQueue,
		Logger:      logger,
	})
	if err != nil {
		return err
	}
	logger.Info("SFTP-Host-Schlüssel", "fingerprint", sftpServer.HostKeyFingerprint())
	sftpListener, err := net.Listen("tcp", cfg.SFTPAddress())
	if err != nil {
		return fmt.Errorf("SFTP-Port %s nicht verfügbar: %w", cfg.SFTPAddress(), err)
	}

	mover, err := pelican.New(pelican.Options{
		SourceDir:          cfg.Import.PelicanVolumes,
		FallbackSourceDirs: []string{cfg.Import.PterodactylVolumes},
		StateDir:           cfg.ImportsDirectory(),
		Lookup: func(uuid string) (pelican.Target, error) {
			instance, err := manager.Get(uuid)
			if err != nil {
				return nil, err
			}
			return instance, nil
		},
		Containers: dockerClient.Runtime(),
		UID:        cfg.System.ContainerUID,
		GID:        cfg.System.ContainerGID,
		Logger:     logger,
	})
	if err != nil {
		return err
	}
	defer mover.Wait()

	// rclone legt Uploads ohne bekannte Größe vorher als Datei ab; dafür das Datenverzeichnis statt /tmp
	// Reste eines abgebrochenen Laufs verwerfen (gehört allein dem Daemon)
	if err := os.RemoveAll(cfg.TempDirectory()); err != nil {
		logger.Warn("Temp-Verzeichnis nicht geleert", "error", err)
	}
	if err := os.MkdirAll(cfg.TempDirectory(), 0o700); err != nil {
		return fmt.Errorf("Temp-Verzeichnis nicht anlegbar: %w", err)
	}
	if err := os.Setenv("TMPDIR", cfg.TempDirectory()); err != nil {
		return err
	}
	backups := backup.New(backup.Options{
		Panel:    panelClient,
		Servers:  manager,
		LocalDir: cfg.BackupsDirectory(),
		Logger:   logger,
	})
	defer backups.Shutdown()
	if removed := backup.RemovePartial(cfg.BackupsDirectory()); removed > 0 {
		logger.Info("Unfertige lokale Backups entfernt", "files", removed)
	}

	transfers, err := transfer.New(transfer.Options{
		Panel:      panelClient,
		Servers:    manager,
		StateDir:   cfg.TransfersDirectory(),
		BackupsDir: cfg.BackupsDirectory(),
		VolumesDir: cfg.VolumesDirectory(),
		Logger:     logger,
	})
	if err != nil {
		return fmt.Errorf("Transfers nicht nutzbar: %w", err)
	}
	transfers.Recover()
	defer transfers.Shutdown()

	server := api.New(api.Options{
		Config:    cfg,
		Host:      h,
		Metrics:   buffer,
		Docker:    dockerClient,
		Servers:   manager,
		Tokens:    verifier,
		Activity:  activityQueue,
		SFTP:      sftpServer,
		Imports:   mover,
		Backups:   backups,
		Transfers: transfers,
		Updates: &selfupdate.Updater{
			Dir:         cfg.UpdateDirectory(),
			Current:     version.String(),
			Fetch:       panelClient,
			Platform:    selfupdate.Platform(),
			TriggerUnit: "/etc/systemd/system/gsp-daemon-update.path",
			Logger:      logger,
		},
		Logger:  logger,
		Version: version.String(),
	})
	if err := server.ResetUploads(); err != nil {
		logger.Warn("Reste alter Uploads nicht gelöscht", "error", err)
	}
	background.Go(func() { server.RunUploadJanitor(ctx) })
	background.Go(func() {
		if err := sftpServer.Serve(ctx, sftpListener); err != nil {
			logger.Error("SFTP-Server beendet", "error", err)
		}
	})
	runErr := server.Run(ctx)
	stop()
	background.Wait()
	saveMetrics()
	if runErr != nil && !errors.Is(runErr, context.Canceled) {
		return runErr
	}
	logger.Info("Daemon beendet")
	return nil
}
