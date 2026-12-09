package api

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"

	"github.com/coder/websocket"

	"github.com/lostevo/gameserverpanel/daemon/internal/panel"
	"github.com/lostevo/gameserverpanel/daemon/internal/server"
	"github.com/lostevo/gameserverpanel/daemon/internal/token"
)

const (
	wsAuthTimeout     = 10 * time.Second
	wsWriteTimeout    = 10 * time.Second
	wsPingInterval    = 30 * time.Second
	wsMaxMessageBytes = 16 * 1024
	// wsMaxPerServer begrenzt gleichzeitige Verbindungen pro Server (offene Tabs aller Nutzer).
	wsMaxPerServer = 50
	// wsConsoleFlush bündelt Konsolenzeilen, damit schnelle Ausgabe nicht tausende Nachrichten erzeugt.
	wsConsoleFlush    = 50 * time.Millisecond
	wsConsoleBatch    = 500
	wsConsoleHistory  = 500
	wsInstallHistory  = 2000
	wsTokenWarning    = time.Minute
	wsCommandBurst    = 20
	wsCommandRate     = 10 // pro Sekunde
	maxCommandLength  = 4000
	permConsoleRead   = "control.console.read"
	permConsoleWrite  = "control.console.write"
	activityCommand   = "server:console.command"
	activityMaxLength = 1000
)

// Close-Codes der Verbindung (wsCloseCodes in packages/shared).
const (
	closeAuthFailed    websocket.StatusCode = 4001
	closeTokenExpired  websocket.StatusCode = 4002
	closeTokenRevoked  websocket.StatusCode = 4003
	closeServerDeleted websocket.StatusCode = 4004
	closeSuspended     websocket.StatusCode = 4005
	closeLagging       websocket.StatusCode = 4008
)

// Nachrichten an den Browser (wsServerMessageSchema in packages/shared).
type wsReady struct {
	Type        string          `json:"type"`
	Permissions []string        `json:"permissions"`
	ExpiresAt   time.Time       `json:"expiresAt"`
	Status      server.Snapshot `json:"status"`
	Stats       *server.Stats   `json:"stats"`
	Console     []string        `json:"console"`
	Install     []string        `json:"install"`
}

type wsLines struct {
	Type  string   `json:"type"`
	Lines []string `json:"lines"`
}

type wsStatus struct {
	Type   string          `json:"type"`
	Status server.Snapshot `json:"status"`
}

type wsStats struct {
	Type  string       `json:"type"`
	Stats server.Stats `json:"stats"`
}

type wsAuthOK struct {
	Type        string    `json:"type"`
	Permissions []string  `json:"permissions"`
	ExpiresAt   time.Time `json:"expiresAt"`
}

type wsExpiring struct {
	Type      string    `json:"type"`
	ExpiresAt time.Time `json:"expiresAt"`
}

type wsError struct {
	Type    string `json:"type"`
	Code    string `json:"code"`
	Message string `json:"message"`
}

// wsClientMessage ist eine Nachricht des Browsers (wsClientMessageSchema in packages/shared).
type wsClientMessage struct {
	Type    string `json:"type"`
	Token   string `json:"token,omitempty"`
	Command string `json:"command,omitempty"`
}

// ActivitySink nimmt Einträge für das Aktivitätsprotokoll des Panels an.
type ActivitySink interface {
	Add(entry panel.Activity)
}

// wsHub kennt alle Verbindungen, um Grenzen durchzusetzen und gesperrte Nutzer zu trennen.
type wsHub struct {
	mu      sync.Mutex
	clients map[string]map[*wsClient]struct{}
}

func newHub() *wsHub {
	return &wsHub{clients: map[string]map[*wsClient]struct{}{}}
}

func (h *wsHub) add(client *wsClient) bool {
	h.mu.Lock()
	defer h.mu.Unlock()
	set := h.clients[client.serverUUID]
	if len(set) >= wsMaxPerServer {
		return false
	}
	if set == nil {
		set = map[*wsClient]struct{}{}
		h.clients[client.serverUUID] = set
	}
	set[client] = struct{}{}
	return true
}

func (h *wsHub) remove(client *wsClient) {
	h.mu.Lock()
	defer h.mu.Unlock()
	set := h.clients[client.serverUUID]
	delete(set, client)
	if len(set) == 0 {
		delete(h.clients, client.serverUUID)
	}
}

// kick trennt Verbindungen eines Servers: die der genannten Nutzer oder, ohne Nutzer, alle.
func (h *wsHub) kick(serverUUID string, users []string, code websocket.StatusCode, reason string) {
	h.mu.Lock()
	defer h.mu.Unlock()
	for client := range h.clients[serverUUID] {
		if len(users) == 0 || containsString(users, client.subject()) {
			client.stop(code, reason)
		}
	}
}

// count ist die Zahl der Verbindungen eines Servers.
func (h *wsHub) count(serverUUID string) int {
	h.mu.Lock()
	defer h.mu.Unlock()
	return len(h.clients[serverUUID])
}

func containsString(list []string, value string) bool {
	for _, entry := range list {
		if entry == value {
			return true
		}
	}
	return false
}

// wsClient ist eine angemeldete Verbindung.
type wsClient struct {
	serverUUID string
	ip         string
	conn       *websocket.Conn
	cancel     context.CancelFunc

	mu         sync.Mutex
	claims     token.Claims
	closeCode  websocket.StatusCode
	closeText  string
	tokens     float64
	lastRefill time.Time
}

func (c *wsClient) subject() string {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.claims.Subject
}

func (c *wsClient) currentClaims() token.Claims {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.claims
}

// stop beendet die Verbindung mit Code und Grund; der erste Grund gilt.
func (c *wsClient) stop(code websocket.StatusCode, reason string) {
	c.mu.Lock()
	if c.closeCode == 0 {
		c.closeCode, c.closeText = code, reason
	}
	c.mu.Unlock()
	c.cancel()
}

// allowCommand begrenzt Befehle per Token-Bucket.
func (c *wsClient) allowCommand(now time.Time) bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	if !c.lastRefill.IsZero() {
		c.tokens = min(wsCommandBurst, c.tokens+now.Sub(c.lastRefill).Seconds()*wsCommandRate)
	}
	c.lastRefill = now
	if c.tokens < 1 {
		return false
	}
	c.tokens--
	return true
}

// panelOrigin ist das einzige Origin, von dem aus Browser sich verbinden dürfen.
func (s *Server) panelOrigin() string {
	parsed, err := url.Parse(s.opts.Config.PanelURL)
	if err != nil {
		return ""
	}
	return strings.ToLower(parsed.Scheme + "://" + parsed.Host)
}

func (s *Server) handleWebsocket(w http.ResponseWriter, r *http.Request) {
	instance, ok := s.lookupServer(w, r)
	if !ok {
		return
	}
	if s.opts.Tokens == nil {
		writeError(w, http.StatusServiceUnavailable, "websocket_unavailable", "Die Konsole ist auf dieser Node nicht eingerichtet.")
		return
	}
	// Ohne Prüfung des Origin könnte jede Webseite mit einem abgefangenen Token die Konsole öffnen.
	if origin := strings.ToLower(r.Header.Get("Origin")); origin == "" || origin != s.panelOrigin() {
		writeError(w, http.StatusForbidden, "origin_not_allowed", "Verbindungen sind nur vom Panel aus erlaubt.")
		return
	}
	if s.hub.count(instance.UUID()) >= wsMaxPerServer {
		writeError(w, http.StatusTooManyRequests, "too_many_connections", "Zu viele offene Verbindungen zu diesem Server.")
		return
	}
	conn, err := websocket.Accept(w, r, &websocket.AcceptOptions{InsecureSkipVerify: true})
	if err != nil {
		return
	}
	conn.SetReadLimit(wsMaxMessageBytes)
	ctx, cancel := context.WithCancel(s.baseCtx)
	defer cancel()
	client := &wsClient{serverUUID: instance.UUID(), ip: clientAddress(r), conn: conn, cancel: cancel, tokens: wsCommandBurst}

	claims, err := s.wsAuthenticate(ctx, conn, instance.UUID())
	if err != nil {
		code, reason := closeAuthFailed, "Anmeldung fehlgeschlagen."
		switch {
		case errors.Is(err, token.ErrExpired):
			code, reason = closeTokenExpired, "Token abgelaufen."
		case errors.Is(err, token.ErrRevoked):
			code, reason = closeTokenRevoked, "Token gesperrt."
		}
		conn.Close(code, reason)
		return
	}
	client.claims = claims
	if !s.hub.add(client) {
		conn.Close(websocket.StatusTryAgainLater, "Zu viele offene Verbindungen.")
		return
	}
	defer s.hub.remove(client)

	sub, history := instance.SubscribeWithHistory(wsConsoleHistory, wsInstallHistory)
	defer sub.Close()
	if history.Status.Suspended {
		conn.Close(closeSuspended, "Server ist gesperrt.")
		return
	}
	ready := wsReady{
		Type:        "ready",
		Permissions: claims.Permissions,
		ExpiresAt:   claims.Expires().UTC(),
		Status:      history.Status,
		Stats:       history.Stats,
	}
	if claims.Has(permConsoleRead) {
		ready.Console = history.Console
		ready.Install = history.Install
	}
	if err := writeMessage(ctx, conn, ready); err != nil {
		return
	}

	// Lesen und Ping laufen mit eigenem Kontext: bricht coder/websocket ein Read wegen eines beendeten
	// Kontexts ab, schließt es die Verbindung sofort, und der Close-Code unten käme nicht mehr an.
	readCtx, stopReading := context.WithCancel(context.Background())
	defer stopReading()
	incoming := make(chan wsClientMessage)
	readErr := make(chan error, 1)
	go s.wsReadLoop(readCtx, conn, incoming, readErr)
	go wsPingLoop(readCtx, conn)

	code, reason := s.wsServe(ctx, client, instance, sub, incoming, readErr)
	client.mu.Lock()
	if client.closeCode != 0 {
		code, reason = client.closeCode, client.closeText
	}
	client.mu.Unlock()
	conn.Close(code, reason)
}

// wsAuthenticate erwartet als erste Nachricht {"type":"auth","token":…}.
func (s *Server) wsAuthenticate(ctx context.Context, conn *websocket.Conn, serverUUID string) (token.Claims, error) {
	authCtx, cancel := context.WithTimeout(ctx, wsAuthTimeout)
	defer cancel()
	_, data, err := conn.Read(authCtx)
	if err != nil {
		return token.Claims{}, err
	}
	message, err := decodeClientMessage(data)
	if err != nil || message.Type != "auth" {
		return token.Claims{}, token.ErrInvalid
	}
	return s.opts.Tokens.Verify(authCtx, message.Token, serverUUID, token.PurposeConsole)
}

func decodeClientMessage(data []byte) (wsClientMessage, error) {
	var message wsClientMessage
	decoder := json.NewDecoder(bytes.NewReader(data))
	decoder.DisallowUnknownFields()
	err := decoder.Decode(&message)
	return message, err
}

func (s *Server) wsReadLoop(ctx context.Context, conn *websocket.Conn, incoming chan<- wsClientMessage, readErr chan<- error) {
	for {
		_, data, err := conn.Read(ctx)
		if err != nil {
			readErr <- err
			return
		}
		message, err := decodeClientMessage(data)
		if err != nil {
			message = wsClientMessage{Type: "invalid"}
		}
		select {
		case incoming <- message:
		case <-ctx.Done():
			return
		}
	}
}

func wsPingLoop(ctx context.Context, conn *websocket.Conn) {
	ticker := time.NewTicker(wsPingInterval)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			pingCtx, cancel := context.WithTimeout(ctx, wsWriteTimeout)
			err := conn.Ping(pingCtx)
			cancel()
			if err != nil {
				return
			}
		}
	}
}

func writeMessage(ctx context.Context, conn *websocket.Conn, message any) error {
	data, err := json.Marshal(message)
	if err != nil {
		return err
	}
	// Das Herunterfahren bricht ein Write nicht ab: coder/websocket trennt sonst die Verbindung hart, wenn der
	// Kontext endet, während ein Write gerade abgeschlossen wird, und der Close-Code käme nicht mehr an. Das
	// Ende erkennt wsServe am Kontext; jedes Write bleibt durch wsWriteTimeout begrenzt.
	writeCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), wsWriteTimeout)
	defer cancel()
	return conn.Write(writeCtx, websocket.MessageText, data)
}

// wsServe verteilt Ereignisse und Nachrichten, bis die Verbindung endet, und liefert den Close-Code.
func (s *Server) wsServe(ctx context.Context, client *wsClient, instance *server.Server, sub *server.Subscription,
	incoming <-chan wsClientMessage, readErr <-chan error) (websocket.StatusCode, string) {
	conn := client.conn
	var consoleBuffer, installBuffer []string
	flushTimer := time.NewTimer(time.Hour)
	flushTimer.Stop()
	flushPending := false
	scheduleFlush := func() {
		if !flushPending {
			flushPending = true
			flushTimer.Reset(wsConsoleFlush)
		}
	}
	flush := func() error {
		flushPending = false
		if len(installBuffer) > 0 {
			if err := writeMessage(ctx, conn, wsLines{Type: "install", Lines: installBuffer}); err != nil {
				return err
			}
			installBuffer = nil
		}
		if len(consoleBuffer) > 0 {
			if err := writeMessage(ctx, conn, wsLines{Type: "console", Lines: consoleBuffer}); err != nil {
				return err
			}
			consoleBuffer = nil
		}
		return nil
	}

	claims := client.currentClaims()
	warning := time.NewTimer(time.Until(claims.Expires().Add(-wsTokenWarning)))
	expiry := time.NewTimer(time.Until(claims.Expires()))
	defer warning.Stop()
	defer expiry.Stop()
	defer flushTimer.Stop()

	for {
		select {
		case <-ctx.Done():
			return websocket.StatusGoingAway, "Daemon wird beendet."
		case err := <-readErr:
			status := websocket.CloseStatus(err)
			if status == -1 {
				status = websocket.StatusNormalClosure
			}
			if errors.Is(err, websocket.ErrMessageTooBig) {
				return websocket.StatusMessageTooBig, "Nachricht zu groß."
			}
			return status, ""
		case <-flushTimer.C:
			if err := flush(); err != nil {
				return websocket.StatusInternalError, ""
			}
		case <-warning.C:
			if err := writeMessage(ctx, conn, wsExpiring{Type: "token_expiring", ExpiresAt: client.currentClaims().Expires().UTC()}); err != nil {
				return websocket.StatusInternalError, ""
			}
		case <-expiry.C:
			return closeTokenExpired, "Token abgelaufen."
		case event, open := <-sub.Events():
			if !open {
				if sub.Lagged() {
					return closeLagging, "Verbindung zu langsam."
				}
				return websocket.StatusGoingAway, "Daemon wird beendet."
			}
			canRead := client.currentClaims().Has(permConsoleRead)
			switch event.Type {
			case server.EventConsole:
				if canRead {
					consoleBuffer = append(consoleBuffer, event.Line)
					scheduleFlush()
				}
			case server.EventInstall:
				if canRead {
					installBuffer = append(installBuffer, event.Line)
					scheduleFlush()
				}
			case server.EventStatus:
				if err := flush(); err != nil {
					return websocket.StatusInternalError, ""
				}
				if err := writeMessage(ctx, conn, wsStatus{Type: "status", Status: event.Status}); err != nil {
					return websocket.StatusInternalError, ""
				}
				if event.Status.Suspended {
					return closeSuspended, "Server ist gesperrt."
				}
			case server.EventStats:
				if err := writeMessage(ctx, conn, wsStats{Type: "stats", Stats: event.Stats}); err != nil {
					return websocket.StatusInternalError, ""
				}
			case server.EventDeleted:
				_ = flush()
				return closeServerDeleted, "Server wurde gelöscht."
			}
			if len(consoleBuffer)+len(installBuffer) >= wsConsoleBatch {
				if err := flush(); err != nil {
					return websocket.StatusInternalError, ""
				}
			}
		case message := <-incoming:
			if s.opts.Tokens.IsRevoked(client.currentClaims()) {
				return closeTokenRevoked, "Token gesperrt."
			}
			reply, closeCode := s.wsHandleMessage(ctx, client, instance, message)
			if closeCode != 0 {
				return closeCode, "Anmeldung fehlgeschlagen."
			}
			if reply != nil {
				if err := writeMessage(ctx, conn, reply); err != nil {
					return websocket.StatusInternalError, ""
				}
			}
			if message.Type == "auth" && closeCode == 0 {
				renewed := client.currentClaims()
				warning.Reset(time.Until(renewed.Expires().Add(-wsTokenWarning)))
				expiry.Reset(time.Until(renewed.Expires()))
			}
		}
	}
}

// wsHandleMessage führt eine Nachricht des Browsers aus. Ein Close-Code ungleich 0 beendet die Verbindung.
func (s *Server) wsHandleMessage(ctx context.Context, client *wsClient, instance *server.Server, message wsClientMessage) (any, websocket.StatusCode) {
	switch message.Type {
	case "auth":
		claims, err := s.opts.Tokens.Verify(ctx, message.Token, instance.UUID(), token.PurposeConsole)
		current := client.currentClaims()
		if err != nil || claims.Subject != current.Subject {
			return nil, closeAuthFailed
		}
		client.mu.Lock()
		client.claims = claims
		client.mu.Unlock()
		return wsAuthOK{Type: "auth_ok", Permissions: claims.Permissions, ExpiresAt: claims.Expires().UTC()}, 0
	case "command":
		claims := client.currentClaims()
		if !claims.Has(permConsoleWrite) {
			return wsError{Type: "error", Code: "forbidden", Message: "Keine Berechtigung für Konsolenbefehle."}, 0
		}
		command := strings.TrimRight(message.Command, "\r\n")
		if command == "" || len(command) > maxCommandLength || strings.ContainsAny(command, "\r\n") {
			return wsError{Type: "error", Code: "invalid_command", Message: "Befehl muss eine Zeile mit 1–4000 Zeichen sein."}, 0
		}
		if !client.allowCommand(time.Now()) {
			return wsError{Type: "error", Code: "rate_limited", Message: "Zu viele Befehle, bitte kurz warten."}, 0
		}
		if err := instance.SendCommand(command); err != nil {
			var serverErr *server.Error
			if errors.As(err, &serverErr) {
				return wsError{Type: "error", Code: serverErr.Code, Message: serverErr.Message}, 0
			}
			return wsError{Type: "error", Code: "command_failed", Message: "Befehl nicht gesendet."}, 0
		}
		if s.opts.Activity != nil {
			s.opts.Activity.Add(panel.Activity{
				Event:      activityCommand,
				Server:     instance.UUID(),
				User:       claims.Subject,
				IP:         client.ip,
				At:         time.Now().UTC(),
				Properties: map[string]string{"command": truncate(command, activityMaxLength)},
			})
		}
		return nil, 0
	default:
		return wsError{Type: "error", Code: "invalid_message", Message: "Unbekannte Nachricht."}, 0
	}
}

// handleRevokeTokens sperrt Tokens für einen Server (Rechte entzogen, Besitzer gewechselt) und trennt
// betroffene Verbindungen.
func (s *Server) handleRevokeTokens(w http.ResponseWriter, r *http.Request) {
	instance, ok := s.lookupServer(w, r)
	if !ok {
		return
	}
	var body struct {
		Users []string `json:"users"`
	}
	if !readJSON(w, r, 64*1024, &body) {
		return
	}
	if len(body.Users) > 1000 {
		writeError(w, http.StatusBadRequest, "invalid_body", "Höchstens 1000 Nutzer pro Anfrage.")
		return
	}
	if s.opts.Tokens != nil {
		s.opts.Tokens.Revoke(instance.UUID(), body.Users)
	}
	s.hub.kick(instance.UUID(), body.Users, closeTokenRevoked, "Zugriff entzogen.")
	s.closeSessions(instance.UUID(), body.Users)
	w.WriteHeader(http.StatusNoContent)
}
