// Package sftpd ist der SFTP-Server des Daemons. Nutzer melden sich mit "<benutzername>.<shortId>" und
// ihrem Panel-Passwort oder einem im Panel hinterlegten SSH-Schlüssel an; das Panel prüft die Anmeldung
// und nennt die Rechte. Jede Sitzung sieht nur das Volume ihres Servers, mit denselben Regeln wie der
// Dateimanager (Denylist, Speicherplatz, Symlinks).
package sftpd

import (
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/pem"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/pkg/sftp"
	"golang.org/x/crypto/ssh"

	"github.com/lostevo/gameserverpanel/daemon/internal/panel"
	"github.com/lostevo/gameserverpanel/daemon/internal/server"
)

const (
	// handshakeTimeout begrenzt Verbindungsaufbau und Anmeldung.
	handshakeTimeout = 30 * time.Second
	// maxConnections: so viele SFTP-Verbindungen nimmt die Node gleichzeitig an.
	maxConnections = 512
	// maxFailuresPerIP: so viele fehlgeschlagene Anmeldungen pro Adresse und Minute, danach wird abgelehnt.
	maxFailuresPerIP = 10
	failureWindow    = time.Minute
	// authTimeout begrenzt die Rückfrage beim Panel.
	authTimeout = 10 * time.Second
)

// Authenticator prüft Zugangsdaten beim Panel.
type Authenticator interface {
	SFTPAuth(ctx context.Context, request panel.SFTPAuthRequest) (panel.SFTPAuthResult, error)
}

// ServerLookup findet Server dieser Node.
type ServerLookup interface {
	Get(uuid string) (*server.Server, error)
}

// ActivitySink nimmt Einträge für das Aktivitätsprotokoll an.
type ActivitySink interface {
	Add(entry panel.Activity)
}

// Options sind die Abhängigkeiten des SFTP-Servers.
type Options struct {
	// Address ist die Adresse, auf der gelauscht wird, z. B. "0.0.0.0:2022".
	Address     string
	HostKeyPath string
	Auth        Authenticator
	Servers     ServerLookup
	Activity    ActivitySink
	Logger      *slog.Logger
}

// Server nimmt SFTP-Verbindungen an.
type Server struct {
	opts   Options
	config *ssh.ServerConfig

	mu       sync.Mutex
	sessions map[*session]struct{}
	failures map[string][]time.Time
	listener net.Listener
	closed   bool
}

type session struct {
	conn   ssh.Conn
	server string
	user   string
}

// New lädt den Host-Schlüssel (und erzeugt ihn beim ersten Start) und baut den Server.
func New(opts Options) (*Server, error) {
	if opts.Logger == nil {
		opts.Logger = slog.New(slog.DiscardHandler)
	}
	signer, err := loadHostKey(opts.HostKeyPath)
	if err != nil {
		return nil, err
	}
	s := &Server{opts: opts, sessions: map[*session]struct{}{}, failures: map[string][]time.Time{}}
	s.config = &ssh.ServerConfig{
		ServerVersion:     "SSH-2.0-GSP",
		MaxAuthTries:      6,
		PasswordCallback:  s.passwordCallback,
		PublicKeyCallback: s.publicKeyCallback,
	}
	s.config.AddHostKey(signer)
	return s, nil
}

// HostKeyFingerprint ist der SHA256-Fingerabdruck des Host-Schlüssels, wie ihn SFTP-Programme zeigen.
func (s *Server) HostKeyFingerprint() string {
	signer, err := loadHostKey(s.opts.HostKeyPath)
	if err != nil {
		return ""
	}
	return ssh.FingerprintSHA256(signer.PublicKey())
}

// loadHostKey liest den Ed25519-Schlüssel oder legt ihn mit Rechten 600 an.
func loadHostKey(path string) (ssh.Signer, error) {
	data, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		_, private, genErr := ed25519.GenerateKey(rand.Reader)
		if genErr != nil {
			return nil, genErr
		}
		block, marshalErr := ssh.MarshalPrivateKey(private, "gsp-daemon")
		if marshalErr != nil {
			return nil, marshalErr
		}
		data = pem.EncodeToMemory(block)
		if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
			return nil, err
		}
		if err := os.WriteFile(path, data, 0o600); err != nil {
			return nil, fmt.Errorf("SFTP-Host-Schlüssel nicht gespeichert: %w", err)
		}
	} else if err != nil {
		return nil, fmt.Errorf("SFTP-Host-Schlüssel nicht lesbar: %w", err)
	}
	signer, err := ssh.ParsePrivateKey(data)
	if err != nil {
		return nil, fmt.Errorf("SFTP-Host-Schlüssel ungültig: %w", err)
	}
	return signer, nil
}

// Run lauscht, bis ctx endet.
func (s *Server) Run(ctx context.Context) error {
	listener, err := net.Listen("tcp", s.opts.Address)
	if err != nil {
		return fmt.Errorf("SFTP-Port %s nicht verfügbar: %w", s.opts.Address, err)
	}
	return s.Serve(ctx, listener)
}

// Serve nimmt Verbindungen auf listener an, bis ctx endet; offene Sitzungen werden dann getrennt.
func (s *Server) Serve(ctx context.Context, listener net.Listener) error {
	s.mu.Lock()
	s.listener = listener
	s.mu.Unlock()
	s.opts.Logger.Info("SFTP lauscht", "address", listener.Addr().String())
	go func() {
		<-ctx.Done()
		s.Close()
	}()
	var wg sync.WaitGroup
	defer wg.Wait()
	for {
		conn, err := listener.Accept()
		if err != nil {
			s.mu.Lock()
			closed := s.closed
			s.mu.Unlock()
			if closed || errors.Is(err, net.ErrClosed) {
				return nil
			}
			var netErr net.Error
			if errors.As(err, &netErr) && netErr.Timeout() {
				time.Sleep(50 * time.Millisecond)
				continue
			}
			return err
		}
		if s.count() >= maxConnections {
			conn.Close()
			continue
		}
		wg.Go(func() { s.handle(ctx, conn) })
	}
}

// Close beendet das Lauschen und trennt alle Sitzungen.
func (s *Server) Close() {
	s.mu.Lock()
	s.closed = true
	listener := s.listener
	sessions := make([]*session, 0, len(s.sessions))
	for item := range s.sessions {
		sessions = append(sessions, item)
	}
	s.mu.Unlock()
	if listener != nil {
		listener.Close()
	}
	for _, item := range sessions {
		item.conn.Close()
	}
}

func (s *Server) count() int {
	s.mu.Lock()
	defer s.mu.Unlock()
	return len(s.sessions)
}

// Disconnect trennt die Sitzungen eines Servers: der genannten Nutzer oder, ohne Nutzer, alle.
func (s *Server) Disconnect(serverUUID string, users []string) {
	s.mu.Lock()
	var matched []*session
	for item := range s.sessions {
		if item.server != serverUUID {
			continue
		}
		if len(users) == 0 || containsString(users, item.user) {
			matched = append(matched, item)
		}
	}
	s.mu.Unlock()
	for _, item := range matched {
		item.conn.Close()
	}
}

// Sessions ist die Zahl offener Sitzungen (für Tests und Diagnose).
func (s *Server) Sessions() int {
	return s.count()
}

func containsString(list []string, value string) bool {
	for _, item := range list {
		if item == value {
			return true
		}
	}
	return false
}

func remoteIP(addr net.Addr) string {
	host, _, err := net.SplitHostPort(addr.String())
	if err != nil {
		return addr.String()
	}
	return host
}

// throttled meldet, ob eine Adresse zu viele fehlgeschlagene Anmeldungen hatte.
func (s *Server) throttled(ip string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	now := time.Now()
	recent := s.failures[ip][:0]
	for _, at := range s.failures[ip] {
		if now.Sub(at) < failureWindow {
			recent = append(recent, at)
		}
	}
	if len(recent) == 0 {
		delete(s.failures, ip)
	} else {
		s.failures[ip] = recent
	}
	return len(recent) >= maxFailuresPerIP
}

func (s *Server) recordFailure(ip string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if len(s.failures) > 10_000 {
		s.failures = map[string][]time.Time{}
	}
	s.failures[ip] = append(s.failures[ip], time.Now())
}

var errDenied = errors.New("Anmeldung abgelehnt")

func (s *Server) authenticate(meta ssh.ConnMetadata, request panel.SFTPAuthRequest) (*ssh.Permissions, error) {
	ip := remoteIP(meta.RemoteAddr())
	if s.throttled(ip) {
		return nil, errDenied
	}
	request.Username = meta.User()
	request.IP = ip
	if len(request.Username) > 200 || !strings.Contains(request.Username, ".") {
		s.recordFailure(ip)
		return nil, errDenied
	}
	ctx, cancel := context.WithTimeout(context.Background(), authTimeout)
	defer cancel()
	result, err := s.opts.Auth.SFTPAuth(ctx, request)
	if err != nil {
		var panelErr *panel.Error
		if !errors.As(err, &panelErr) || panelErr.Status >= 500 {
			s.opts.Logger.Warn("SFTP-Anmeldung nicht prüfbar, Panel nicht erreichbar", "error", err)
		}
		s.recordFailure(ip)
		return nil, errDenied
	}
	if _, err := s.opts.Servers.Get(result.Server); err != nil || result.User == "" {
		s.recordFailure(ip)
		return nil, errDenied
	}
	if !containsString(result.Permissions, "file.sftp") {
		s.recordFailure(ip)
		return nil, errDenied
	}
	return &ssh.Permissions{Extensions: map[string]string{
		"server":      result.Server,
		"user":        result.User,
		"permissions": strings.Join(result.Permissions, ","),
	}}, nil
}

func (s *Server) passwordCallback(meta ssh.ConnMetadata, password []byte) (*ssh.Permissions, error) {
	if len(password) == 0 || len(password) > 1024 {
		return nil, errDenied
	}
	return s.authenticate(meta, panel.SFTPAuthRequest{Type: "password", Password: string(password)})
}

func (s *Server) publicKeyCallback(meta ssh.ConnMetadata, key ssh.PublicKey) (*ssh.Permissions, error) {
	encoded := strings.TrimSpace(string(ssh.MarshalAuthorizedKey(key)))
	return s.authenticate(meta, panel.SFTPAuthRequest{Type: "public_key", PublicKey: encoded})
}

func (s *Server) handle(ctx context.Context, conn net.Conn) {
	defer conn.Close()
	_ = conn.SetDeadline(time.Now().Add(handshakeTimeout))
	sshConn, channels, requests, err := ssh.NewServerConn(conn, s.config)
	if err != nil {
		return
	}
	_ = conn.SetDeadline(time.Time{})
	defer sshConn.Close()
	go ssh.DiscardRequests(requests)

	extensions := sshConn.Permissions.Extensions
	instance, err := s.opts.Servers.Get(extensions["server"])
	if err != nil {
		return
	}
	current := &session{conn: sshConn, server: instance.UUID(), user: extensions["user"]}
	s.mu.Lock()
	if s.closed {
		s.mu.Unlock()
		return
	}
	s.sessions[current] = struct{}{}
	s.mu.Unlock()
	defer func() {
		s.mu.Lock()
		delete(s.sessions, current)
		s.mu.Unlock()
	}()
	s.opts.Logger.Debug("SFTP-Sitzung geöffnet", "server", current.server, "user", current.user)

	permissions := map[string]bool{}
	for _, permission := range strings.Split(extensions["permissions"], ",") {
		permissions[permission] = true
	}
	handler := &handler{
		server:      instance,
		user:        current.user,
		ip:          remoteIP(sshConn.RemoteAddr()),
		permissions: permissions,
		activity:    s.opts.Activity,
	}
	for newChannel := range channels {
		if newChannel.ChannelType() != "session" {
			_ = newChannel.Reject(ssh.UnknownChannelType, "Nur SFTP wird unterstützt.")
			continue
		}
		channel, channelRequests, err := newChannel.Accept()
		if err != nil {
			continue
		}
		go s.serveChannel(ctx, channel, channelRequests, handler)
	}
}

// serveChannel startet das SFTP-Subsystem; Shell, Befehle und Weiterleitungen werden abgelehnt.
func (s *Server) serveChannel(ctx context.Context, channel ssh.Channel, requests <-chan *ssh.Request, h *handler) {
	defer channel.Close()
	started := false
	for request := range requests {
		ok := false
		if !started && request.Type == "subsystem" && len(request.Payload) >= 4 && string(request.Payload[4:]) == "sftp" {
			ok, started = true, true
		}
		_ = request.Reply(ok, nil)
		if ok {
			go s.serveSFTP(ctx, channel, h)
		}
	}
}

func (s *Server) serveSFTP(ctx context.Context, channel ssh.Channel, h *handler) {
	server := sftp.NewRequestServer(channel, sftp.Handlers{FileGet: h, FilePut: h, FileCmd: h, FileList: h},
		sftp.WithStartDirectory("/"))
	go func() {
		<-ctx.Done()
		server.Close()
	}()
	if err := server.Serve(); err != nil && !errors.Is(err, io.EOF) {
		s.opts.Logger.Debug("SFTP-Sitzung beendet", "error", err)
	}
	server.Close()
	channel.Close()
}
