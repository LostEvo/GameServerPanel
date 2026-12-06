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
	"strconv"
	"time"

	"golang.org/x/crypto/acme/autocert"

	"github.com/lostevo/gameserverpanel/daemon/internal/config"
	"github.com/lostevo/gameserverpanel/daemon/internal/docker"
	"github.com/lostevo/gameserverpanel/daemon/internal/host"
	"github.com/lostevo/gameserverpanel/daemon/internal/metrics"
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
	Logger  *slog.Logger
	Version string
}

// Server beantwortet die Anfragen des Panels.
type Server struct {
	opts Options
}

// New erzeugt den Server.
func New(opts Options) *Server {
	return &Server{opts: opts}
}

// Handler enthält alle Routen samt Middleware.
func (s *Server) Handler() http.Handler {
	mux := http.NewServeMux()
	route(mux, "/api/health", http.HandlerFunc(s.handleHealth))
	route(mux, "/api/system", s.requireToken(http.HandlerFunc(s.handleSystem)))
	route(mux, "/api/metrics", s.requireToken(http.HandlerFunc(s.handleMetrics)))
	mux.HandleFunc("/", func(w http.ResponseWriter, _ *http.Request) {
		writeError(w, http.StatusNotFound, "not_found", "Unbekannter Endpunkt.")
	})
	return s.recoverPanics(s.logRequests(secureHeaders(mux)))
}

// route registriert einen GET-Endpunkt; andere Methoden auf demselben Pfad bekommen 405 statt 404.
func route(mux *http.ServeMux, path string, handler http.Handler) {
	mux.Handle("GET "+path, handler)
	mux.HandleFunc(path, func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Allow", "GET, HEAD")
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
