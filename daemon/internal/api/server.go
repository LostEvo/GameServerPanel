// Package api ist der HTTP-Server des Daemons, über den Panel und Worker die Node abfragen.
package api

import (
	"context"
	"crypto/tls"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"time"

	"golang.org/x/crypto/acme/autocert"

	"github.com/lostevo/gameserverpanel/daemon/internal/config"
	"github.com/lostevo/gameserverpanel/daemon/internal/docker"
	"github.com/lostevo/gameserverpanel/daemon/internal/host"
	"github.com/lostevo/gameserverpanel/daemon/internal/metrics"
	"github.com/lostevo/gameserverpanel/daemon/internal/server"
	"github.com/lostevo/gameserverpanel/daemon/internal/token"
)

// DockerStatus liefert den Zustand der Docker-Engine.
type DockerStatus interface {
	Status(ctx context.Context) (docker.Status, error)
}

// Options sind die Abhängigkeiten des Servers.
type Options struct {
	Config  *config.Config
	Host    *host.Host
	Metrics *metrics.Buffer
	Docker  DockerStatus
	Servers *server.Manager
	// Tokens prüft die Anmeldung von Browsern am WebSocket; ohne Prüfung ist die Konsole abgeschaltet.
	Tokens *token.Verifier
	// Activity nimmt Konsolenbefehle für das Aktivitätsprotokoll des Panels an (optional).
	Activity ActivitySink
	// SFTP trennt SFTP-Sitzungen bei Entzug, Sperre und Löschen (optional).
	SFTP SessionCloser
	// Imports übernimmt Server-Dateien aus Pelican (optional).
	Imports ImportService
	// Backups erstellt und spielt Backups zurück (optional).
	Backups BackupService
	// Transfers überträgt Server zwischen Nodes (optional).
	Transfers TransferService
	// Updates nimmt Updates des Daemons an (optional).
	Updates UpdateService
	Logger  *slog.Logger
	Version string
}

// SessionCloser trennt Sitzungen eines Servers: der genannten Nutzer oder, ohne Nutzer, alle.
type SessionCloser interface {
	Disconnect(serverUUID string, users []string)
}

// closeSessions trennt neben WebSocket-Verbindungen auch SFTP und verwirft unfertige Uploads.
func (s *Server) closeSessions(serverUUID string, users []string) {
	if s.opts.SFTP != nil {
		s.opts.SFTP.Disconnect(serverUUID, users)
	}
	s.uploads.dropServer(serverUUID, users)
}

// Server beantwortet die Anfragen des Panels.
type Server struct {
	opts Options
	hub  *wsHub
	// uploads sind unfertige Uploads aus dem Browser.
	uploads *uploadStore
	// baseCtx endet beim Herunterfahren und trennt dann alle WebSocket-Verbindungen.
	baseCtx   context.Context
	cancelAll context.CancelFunc
}

// New erzeugt den Server.
func New(opts Options) *Server {
	ctx, cancel := context.WithCancel(context.Background())
	return &Server{
		opts: opts, hub: newHub(), baseCtx: ctx, cancelAll: cancel,
		uploads: newUploadStore(opts.Config.UploadsDirectory(), opts.Logger),
	}
}

// CloseConnections trennt alle WebSocket-Verbindungen (beim Herunterfahren).
func (s *Server) CloseConnections() {
	s.cancelAll()
}

// Handler enthält alle Routen samt Middleware.
func (s *Server) Handler() http.Handler {
	mux := http.NewServeMux()
	auth := func(handler http.HandlerFunc) http.Handler { return s.requireToken(handler) }
	routes(mux, "/api/health", methods{http.MethodGet: http.HandlerFunc(s.handleHealth)})
	routes(mux, "/api/system", methods{http.MethodGet: auth(s.handleSystem)})
	routes(mux, "/api/metrics", methods{http.MethodGet: auth(s.handleMetrics)})
	routes(mux, "/api/update", methods{
		http.MethodGet:  auth(s.handleUpdateStatus),
		http.MethodPost: auth(s.handleStartUpdate),
	})
	routes(mux, "/api/servers", methods{http.MethodGet: auth(s.handleListServers)})
	routes(mux, "/api/servers/{uuid}", methods{
		http.MethodGet:    auth(s.handleGetServer),
		http.MethodPut:    auth(s.handlePutServer),
		http.MethodDelete: auth(s.handleDeleteServer),
	})
	routes(mux, "/api/servers/{uuid}/install", methods{http.MethodPost: auth(s.handleInstallServer)})
	routes(mux, "/api/servers/{uuid}/import", methods{
		http.MethodGet:    auth(s.handleImportStatus),
		http.MethodPost:   auth(s.handleImportStart),
		http.MethodDelete: auth(s.handleImportForget),
	})
	routes(mux, "/api/servers/{uuid}/backups", methods{
		http.MethodGet:  auth(s.handleListBackupJobs),
		http.MethodPost: auth(s.handleCreateBackup),
	})
	routes(mux, "/api/servers/{uuid}/backups/{backup}", methods{http.MethodDelete: auth(s.handleDeleteBackup)})
	routes(mux, "/api/servers/{uuid}/backups/{backup}/restore", methods{http.MethodPost: auth(s.handleRestoreBackup)})
	routes(mux, "/api/servers/{uuid}/transfer", methods{
		http.MethodGet:    auth(s.handleTransferStatus),
		http.MethodPost:   auth(s.handleTransferSend),
		http.MethodDelete: auth(s.handleTransferAbort),
	})
	routes(mux, "/api/transfers", methods{http.MethodPost: auth(s.handleTransferPrepare)})
	// Die Quell-Node schickt die Dateien mit einem Einmal-Token des Panels, nicht mit dem Node-Token.
	routes(mux, "/api/transfers/{uuid}/archive", methods{http.MethodPost: http.HandlerFunc(s.handleTransferReceive)})
	routes(mux, "/api/servers/{uuid}/install-log", methods{http.MethodGet: auth(s.handleInstallLog)})
	routes(mux, "/api/servers/{uuid}/power", methods{http.MethodPost: auth(s.handlePower)})
	routes(mux, "/api/servers/{uuid}/commands", methods{http.MethodPost: auth(s.handleCommand)})
	routes(mux, "/api/servers/{uuid}/logs", methods{http.MethodGet: auth(s.handleListLogs)})
	routes(mux, "/api/servers/{uuid}/logs/{date}", methods{http.MethodGet: auth(s.handleReadLog)})
	routes(mux, "/api/servers/{uuid}/logs/{date}/download", methods{http.MethodGet: auth(s.handleDownloadLog)})
	routes(mux, "/api/servers/{uuid}/ws/revoke", methods{http.MethodPost: auth(s.handleRevokeTokens)})
	routes(mux, "/api/metrics/servers", methods{http.MethodGet: auth(s.handleServerMetrics)})
	routes(mux, "/api/servers/{uuid}/files/list", methods{http.MethodGet: auth(s.handleListFiles)})
	routes(mux, "/api/servers/{uuid}/files/contents", methods{http.MethodGet: auth(s.handleFileContents)})
	routes(mux, "/api/servers/{uuid}/files/write", methods{http.MethodPost: auth(s.handleWriteFile)})
	routes(mux, "/api/servers/{uuid}/files/create-folder", methods{http.MethodPost: auth(s.handleCreateFolder)})
	routes(mux, "/api/servers/{uuid}/files/rename", methods{http.MethodPost: auth(s.handleRenameFiles)})
	routes(mux, "/api/servers/{uuid}/files/copy", methods{http.MethodPost: auth(s.handleCopyFile)})
	routes(mux, "/api/servers/{uuid}/files/delete", methods{http.MethodPost: auth(s.handleDeleteFiles)})
	routes(mux, "/api/servers/{uuid}/files/chmod", methods{http.MethodPost: auth(s.handleChmodFiles)})
	routes(mux, "/api/servers/{uuid}/files/compress", methods{http.MethodPost: auth(s.handleCompressFiles)})
	routes(mux, "/api/servers/{uuid}/files/decompress", methods{http.MethodPost: auth(s.handleDecompressFile)})
	routes(mux, "/api/servers/{uuid}/files/pull", methods{http.MethodPost: auth(s.handlePullFile)})
	routes(mux, "/api/servers/{uuid}/files/sftp-import", methods{http.MethodPost: auth(s.handleSFTPImport)})
	routes(mux, "/api/servers/{uuid}/files/jobs", methods{http.MethodGet: auth(s.handleListFileJobs)})
	routes(mux, "/api/servers/{uuid}/files/jobs/{id}", methods{http.MethodDelete: auth(s.handleCancelFileJob)})
	// Browser laden direkt hoch und herunter, mit einem Token des Panels statt des Node-Tokens.
	routes(mux, "/api/servers/{uuid}/uploads", methods{
		http.MethodPost:    http.HandlerFunc(s.handleCreateUpload),
		http.MethodOptions: s.handleUploadPreflight("POST, OPTIONS"),
	})
	routes(mux, "/api/servers/{uuid}/uploads/{id}", methods{
		http.MethodGet:     http.HandlerFunc(s.handleUploadStatus),
		http.MethodPut:     http.HandlerFunc(s.handleUploadChunk),
		http.MethodDelete:  http.HandlerFunc(s.handleAbortUpload),
		http.MethodOptions: s.handleUploadPreflight("GET, PUT, DELETE, OPTIONS"),
	})
	routes(mux, "/api/servers/{uuid}/download", methods{http.MethodGet: http.HandlerFunc(s.handleDownload)})
	routes(mux, "/api/servers/{uuid}/backups/{backup}/download", methods{http.MethodGet: http.HandlerFunc(s.handleDownloadBackup)})
	// Browser melden sich mit einem Token des Panels in der ersten Nachricht an, nicht mit dem Node-Token.
	routes(mux, "/api/servers/{uuid}/ws", methods{http.MethodGet: http.HandlerFunc(s.handleWebsocket)})
	mux.HandleFunc("/", func(w http.ResponseWriter, _ *http.Request) {
		writeError(w, http.StatusNotFound, "not_found", "Unbekannter Endpunkt.")
	})
	return s.recoverPanics(s.logRequests(secureHeaders(mux)))
}

type methods map[string]http.Handler

// routes registriert die Methoden eines Pfads; andere Methoden bekommen 405 statt 404.
func routes(mux *http.ServeMux, path string, handlers methods) {
	allowed := make([]string, 0, len(handlers)+1)
	for method, handler := range handlers {
		mux.Handle(method+" "+path, handler)
		allowed = append(allowed, method)
		if method == http.MethodGet {
			allowed = append(allowed, http.MethodHead)
		}
	}
	slices.Sort(allowed)
	allow := strings.Join(allowed, ", ")
	mux.HandleFunc(path, func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Allow", allow)
		writeError(w, http.StatusMethodNotAllowed, "method_not_allowed", "Methode nicht erlaubt.")
	})
}

const shutdownTimeout = 10 * time.Second

// Run lauscht, bis ctx endet, und fährt den Server dann geordnet herunter. Fehler beim Binden
// der Ports werden sofort zurückgegeben.
func (s *Server) Run(ctx context.Context) error {
	cfg := s.opts.Config
	api := &http.Server{
		Handler:           s.Handler(),
		ReadHeaderTimeout: 10 * time.Second,
		IdleTimeout:       2 * time.Minute,
		ErrorLog:          slog.NewLogLogger(s.opts.Logger.Handler(), slog.LevelWarn),
	}
	// Shutdown wartet nicht auf übernommene (WebSocket-)Verbindungen; sie werden hier getrennt.
	api.RegisterOnShutdown(s.CloseConnections)
	listener, err := net.Listen("tcp", cfg.Address())
	if err != nil {
		return fmt.Errorf("API-Port %s nicht verfügbar: %w", cfg.Address(), err)
	}

	servers := []*http.Server{api}
	errs := make(chan error, 2)
	if cfg.API.TLS.Mode == config.TLSModeACME {
		manager := &autocert.Manager{
			Prompt:     autocert.AcceptTOS,
			HostPolicy: autocert.HostWhitelist(cfg.API.TLS.Domain),
			Cache:      autocert.DirCache(cfg.CertDirectory()),
			Email:      cfg.API.TLS.Email,
		}
		tlsConfig := manager.TLSConfig()
		tlsConfig.MinVersion = tls.VersionTLS12
		api.TLSConfig = tlsConfig
		challengeAddress := net.JoinHostPort(cfg.API.Host, strconv.Itoa(cfg.API.TLS.HTTPPort))
		challengeListener, err := net.Listen("tcp", challengeAddress)
		if err != nil {
			listener.Close()
			return fmt.Errorf("Port %s für die Let's-Encrypt-Prüfung nicht verfügbar (läuft dort ein Webserver? "+
				"Dann den Daemon hinter diesem als Reverse-Proxy betreiben): %w", challengeAddress, err)
		}
		challenge := &http.Server{Handler: manager.HTTPHandler(nil), ReadHeaderTimeout: 10 * time.Second}
		servers = append(servers, challenge)
		go func() { errs <- ignoreClosed(challenge.Serve(challengeListener)) }()
		go func() { errs <- ignoreClosed(api.Serve(tls.NewListener(listener, tlsConfig))) }()
		s.opts.Logger.Info("API lauscht mit TLS (Let's Encrypt)", "address", cfg.Address(), "domain", cfg.API.TLS.Domain, "challenge", challengeAddress)
	} else {
		go func() { errs <- ignoreClosed(api.Serve(listener)) }()
		s.opts.Logger.Info("API lauscht ohne TLS", "address", cfg.Address())
	}

	var runErr error
	select {
	case <-ctx.Done():
	case runErr = <-errs:
	}
	shutdownCtx, cancel := context.WithTimeout(context.Background(), shutdownTimeout)
	defer cancel()
	for _, server := range servers {
		if err := server.Shutdown(shutdownCtx); err != nil {
			runErr = errors.Join(runErr, err)
		}
	}
	return runErr
}

func ignoreClosed(err error) error {
	if errors.Is(err, http.ErrServerClosed) {
		return nil
	}
	return err
}
