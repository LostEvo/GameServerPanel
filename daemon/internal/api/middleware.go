package api

import (
	"bufio"
	"crypto/subtle"
	"encoding/json"
	"log/slog"
	"net"
	"net/http"
	"runtime/debug"
	"strconv"
	"strings"
	"time"

	"github.com/lostevo/gameserverpanel/daemon/internal/version"
)

type errorBody struct {
	Error   string `json:"error"`
	Message string `json:"message"`
}

func writeJSON(w http.ResponseWriter, status int, body any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(body)
}

func writeError(w http.ResponseWriter, status int, code, message string) {
	writeJSON(w, status, errorBody{Error: code, Message: message})
}

// requireToken prüft "Authorization: Bearer <token_id>.<token>" in konstanter Zeit.
func (s *Server) requireToken(next http.Handler) http.Handler {
	expected := []byte(s.opts.Config.TokenID + "." + s.opts.Config.Token)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		provided, ok := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer ")
		if !ok || subtle.ConstantTimeCompare([]byte(provided), expected) != 1 {
			s.opts.Logger.Warn("Anfrage mit ungültigem Token abgelehnt", "path", r.URL.Path, "remote", clientAddress(r))
			w.Header().Set("WWW-Authenticate", `Bearer realm="gsp-daemon"`)
			writeError(w, http.StatusUnauthorized, "unauthorized", "Token fehlt oder ist ungültig.")
			return
		}
		next.ServeHTTP(w, r)
	})
}

func secureHeaders(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		header := w.Header()
		header.Set("Cache-Control", "no-store")
		header.Set("X-Content-Type-Options", "nosniff")
		header.Set(version.APIVersionHeader, strconv.Itoa(version.APIVersion))
		next.ServeHTTP(w, r)
	})
}

type statusRecorder struct {
	http.ResponseWriter
	status int
}

func (r *statusRecorder) WriteHeader(status int) {
	r.status = status
	r.ResponseWriter.WriteHeader(status)
}

// Unwrap erlaubt http.ResponseController den Zugriff auf den eigentlichen ResponseWriter.
func (r *statusRecorder) Unwrap() http.ResponseWriter { return r.ResponseWriter }

// Hijack übernimmt die Verbindung für WebSockets.
func (r *statusRecorder) Hijack() (net.Conn, *bufio.ReadWriter, error) {
	r.status = http.StatusSwitchingProtocols
	return http.NewResponseController(r.ResponseWriter).Hijack()
}

// logRequests protokolliert Fehlerantworten als Info, erfolgreiche Anfragen nur auf Debug-Ebene,
// da der Worker jede Minute abfragt.
func (s *Server) logRequests(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		started := time.Now()
		recorder := &statusRecorder{ResponseWriter: w, status: http.StatusOK}
		next.ServeHTTP(recorder, r)
		level := slog.LevelDebug
		if recorder.status >= 400 {
			level = slog.LevelInfo
		}
		s.opts.Logger.Log(r.Context(), level, "Anfrage",
			"method", r.Method, "path", r.URL.Path, "status", recorder.status,
			"durationMs", time.Since(started).Milliseconds(), "remote", clientAddress(r))
	})
}

func (s *Server) recoverPanics(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		defer func() {
			if recovered := recover(); recovered != nil {
				if recovered == http.ErrAbortHandler {
					panic(recovered)
				}
				s.opts.Logger.Error("Interner Fehler", "panic", recovered, "path", r.URL.Path, "stack", string(debug.Stack()))
				writeError(w, http.StatusInternalServerError, "internal", "Interner Fehler im Daemon.")
			}
		}()
		next.ServeHTTP(w, r)
	})
}

// clientAddress nennt die Gegenstelle; hinter einem lokalen Reverse-Proxy dessen X-Forwarded-For.
func clientAddress(r *http.Request) string {
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		host = r.RemoteAddr
	}
	if ip := net.ParseIP(host); ip != nil && ip.IsLoopback() {
		if forwarded := r.Header.Get("X-Forwarded-For"); forwarded != "" {
			first, _, _ := strings.Cut(forwarded, ",")
			return strings.TrimSpace(first)
		}
	}
	return host
}
