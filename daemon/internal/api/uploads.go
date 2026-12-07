package api

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"mime"
	"net/http"
	"os"
	"path"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/lostevo/gameserverpanel/daemon/internal/files"
	"github.com/lostevo/gameserverpanel/daemon/internal/panel"
	"github.com/lostevo/gameserverpanel/daemon/internal/server"
	"github.com/lostevo/gameserverpanel/daemon/internal/token"
)

const (
	// UploadChunkBytes ist die größte Teilmenge eines Uploads pro Anfrage.
	UploadChunkBytes = 8 << 20
	// uploadIdleTimeout: so lange bleibt ein angefangener Upload ohne neue Teile erhalten.
	uploadIdleTimeout = time.Hour
	// maxUploadsPerUser: so viele unfertige Uploads darf ein Nutzer je Server gleichzeitig haben.
	maxUploadsPerUser = 50
)

// UploadState ist die Antwort der Upload-Endpunkte (daemonUploadStateSchema in packages/shared).
type UploadState struct {
	ID        string       `json:"id"`
	Path      string       `json:"path"`
	Size      int64        `json:"size"`
	Offset    int64        `json:"offset"`
	ChunkSize int64        `json:"chunkSize"`
	Complete  bool         `json:"complete"`
	Entry     *files.Entry `json:"entry"`
}

type uploadSession struct {
	id     string
	server string
	user   string
	// dir ist der Ordner aus dem Token, target die Datei (Schreibweise für Nutzer).
	dir    string
	target string
	size   int64
	temp   string

	mu      sync.Mutex
	offset  int64
	updated time.Time
	done    bool
}

func (u *uploadSession) state() UploadState {
	return UploadState{ID: u.id, Path: u.target, Size: u.size, Offset: u.offset, ChunkSize: UploadChunkBytes}
}

// uploadStore hält unfertige Uploads im Speicher; Teile liegen im Upload-Verzeichnis.
type uploadStore struct {
	dir    string
	logger *slog.Logger
	now    func() time.Time

	mu       sync.Mutex
	sessions map[string]*uploadSession
}

func newUploadStore(dir string, logger *slog.Logger) *uploadStore {
	return &uploadStore{dir: dir, logger: logger, now: time.Now, sessions: map[string]*uploadSession{}}
}

// ResetUploads löscht Reste unfertiger Uploads; nach einem Neustart gibt es keine Sitzungen mehr dazu.
func (s *Server) ResetUploads() error {
	entries, err := os.ReadDir(s.uploads.dir)
	if err != nil {
		return err
	}
	for _, entry := range entries {
		if strings.HasSuffix(entry.Name(), ".part") {
			if err := os.Remove(filepath.Join(s.uploads.dir, entry.Name())); err != nil {
				return err
			}
		}
	}
	return nil
}

func (u *uploadStore) prune() {
	u.mu.Lock()
	defer u.mu.Unlock()
	now := u.now()
	for id, session := range u.sessions {
		session.mu.Lock()
		expired := now.Sub(session.updated) > uploadIdleTimeout
		session.mu.Unlock()
		if expired {
			_ = os.Remove(session.temp)
			delete(u.sessions, id)
		}
	}
}

// RunUploadJanitor entfernt verwaiste Uploads, bis ctx endet.
func (s *Server) RunUploadJanitor(ctx context.Context) {
	ticker := time.NewTicker(10 * time.Minute)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			s.uploads.prune()
		}
	}
}

// dropServer verwirft alle Uploads eines Servers (gelöscht oder gesperrt).
func (u *uploadStore) dropServer(serverUUID string, users []string) {
	u.mu.Lock()
	defer u.mu.Unlock()
	for id, session := range u.sessions {
		if session.server != serverUUID || (len(users) > 0 && !contains(users, session.user)) {
			continue
		}
		_ = os.Remove(session.temp)
		delete(u.sessions, id)
	}
}

func contains(list []string, value string) bool {
	for _, item := range list {
		if item == value {
			return true
		}
	}
	return false
}

// cors erlaubt Browser-Anfragen nur vom Panel. Anfragen ohne Origin (keine Browser) bleiben erlaubt,
// da sie ohnehin ein gültiges Token brauchen.
func (s *Server) cors(w http.ResponseWriter, r *http.Request, methods string) bool {
	origin := strings.ToLower(r.Header.Get("Origin"))
	if origin == "" {
		return true
	}
	if origin != s.panelOrigin() {
		writeError(w, http.StatusForbidden, "origin_not_allowed", "Anfragen sind nur vom Panel aus erlaubt.")
		return false
	}
	header := w.Header()
	header.Set("Access-Control-Allow-Origin", r.Header.Get("Origin"))
	header.Add("Vary", "Origin")
	header.Set("Access-Control-Allow-Methods", methods)
	header.Set("Access-Control-Allow-Headers", "Authorization, Content-Type")
	header.Set("Access-Control-Max-Age", "600")
	return true
}

func (s *Server) handleUploadPreflight(methods string) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if s.cors(w, r, methods) {
			w.WriteHeader(http.StatusNoContent)
		}
	}
}

// uploadClaims prüft das Upload-Token aus "Authorization: Bearer …".
func (s *Server) uploadClaims(w http.ResponseWriter, r *http.Request, instance *server.Server) (token.Claims, bool) {
	if s.opts.Tokens == nil {
		writeError(w, http.StatusServiceUnavailable, "uploads_disabled", "Uploads sind auf dieser Node nicht eingerichtet.")
		return token.Claims{}, false
	}
	raw, ok := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer ")
	if !ok {
		writeError(w, http.StatusUnauthorized, "unauthorized", "Token fehlt.")
		return token.Claims{}, false
	}
	claims, err := s.opts.Tokens.Verify(r.Context(), raw, instance.UUID(), token.PurposeUpload)
	if err != nil {
		code, message := "token_invalid", "Token ungültig."
		switch {
		case errors.Is(err, token.ErrExpired):
			code, message = "token_expired", "Token abgelaufen."
		case errors.Is(err, token.ErrRevoked):
			code, message = "token_revoked", "Zugriff entzogen."
		}
		writeError(w, http.StatusUnauthorized, code, message)
		return token.Claims{}, false
	}
	if !claims.Has("file.create") {
		writeError(w, http.StatusForbidden, "permission_denied", "Keine Berechtigung zum Hochladen.")
		return token.Claims{}, false
	}
	return claims, true
}

type createUploadRequest struct {
	// Name ist relativ zum Ordner des Tokens und darf Unterordner enthalten ("maps/de_dust.bsp").
	Name string `json:"name"`
	Size int64  `json:"size"`
}

func (s *Server) handleCreateUpload(w http.ResponseWriter, r *http.Request) {
	if !s.cors(w, r, "POST, OPTIONS") {
		return
	}
	instance, ok := s.fileServer(w, r, true)
	if !ok {
		return
	}
	claims, ok := s.uploadClaims(w, r, instance)
	if !ok {
		return
	}
	var body createUploadRequest
	if !readJSON(w, r, 16<<10, &body) {
		return
	}
	limit := int64(s.opts.Config.API.UploadLimitMB) << 20
	if body.Size < 0 || body.Size > limit {
		writeError(w, http.StatusRequestEntityTooLarge, "upload_too_large",
			fmt.Sprintf("Dateien dürfen höchstens %d MiB groß sein.", s.opts.Config.API.UploadLimitMB))
		return
	}
	dir, err := files.Clean(claims.Path)
	if err != nil {
		s.writeFileError(w, err)
		return
	}
	target, err := files.Clean(path.Join(files.Display(dir), body.Name))
	inside := dir == "." || strings.HasPrefix(target, dir+"/")
	if err != nil || strings.TrimSpace(body.Name) == "" || target == dir || !inside {
		s.writeFileError(w, files.ErrInvalidPath)
		return
	}
	filesystem := instance.Files()
	if filesystem.Denied(target) {
		s.writeFileError(w, files.ErrDenied)
		return
	}
	if existing, err := filesystem.Stat(files.Display(target)); err == nil {
		if existing.Type == "directory" {
			s.writeFileError(w, files.ErrIsDirectory)
			return
		}
		if !claims.Has("file.update") {
			writeError(w, http.StatusForbidden, "permission_denied", "Keine Berechtigung, bestehende Dateien zu ersetzen.")
			return
		}
	}
	if available := filesystem.Available(); available >= 0 && body.Size > available {
		s.writeFileError(w, files.ErrDiskFull)
		return
	}

	s.uploads.prune()
	s.uploads.mu.Lock()
	open := 0
	for _, session := range s.uploads.sessions {
		if session.server == instance.UUID() && session.user == claims.Subject {
			open++
		}
	}
	if open >= maxUploadsPerUser {
		s.uploads.mu.Unlock()
		writeError(w, http.StatusTooManyRequests, "too_many_uploads", "Zu viele unfertige Uploads.")
		return
	}
	session := &uploadSession{
		id: newUploadID(), server: instance.UUID(), user: claims.Subject, dir: files.Display(dir),
		target: files.Display(target), size: body.Size, updated: s.uploads.now(),
	}
	session.temp = filepath.Join(s.uploads.dir, session.id+".part")
	file, err := os.OpenFile(session.temp, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if err != nil {
		s.uploads.mu.Unlock()
		s.internalError(w, "Upload konnte nicht angelegt werden", err)
		return
	}
	file.Close()
	s.uploads.sessions[session.id] = session
	s.uploads.mu.Unlock()

	if body.Size == 0 {
		s.finishUpload(w, r, instance, session, claims)
		return
	}
	writeJSON(w, http.StatusCreated, session.state())
}

// uploadSession sucht eine Sitzung, die zum Token passt (gleicher Nutzer, Server und Ordner).
func (s *Server) uploadSession(w http.ResponseWriter, r *http.Request, instance *server.Server, claims token.Claims) (*uploadSession, bool) {
	s.uploads.mu.Lock()
	session, ok := s.uploads.sessions[r.PathValue("id")]
	s.uploads.mu.Unlock()
	if !ok || session.server != instance.UUID() || session.user != claims.Subject || session.dir != files.Display(mustCleanPath(claims.Path)) {
		writeError(w, http.StatusNotFound, "upload_not_found", "Der Upload existiert nicht oder ist abgelaufen.")
		return nil, false
	}
	return session, true
}

func mustCleanPath(raw string) string {
	cleaned, err := files.Clean(raw)
	if err != nil {
		return "."
	}
	return cleaned
}

func (s *Server) handleUploadStatus(w http.ResponseWriter, r *http.Request) {
	if !s.cors(w, r, "GET, PUT, DELETE, OPTIONS") {
		return
	}
	instance, ok := s.lookupServer(w, r)
	if !ok {
		return
	}
	claims, ok := s.uploadClaims(w, r, instance)
	if !ok {
		return
	}
	session, ok := s.uploadSession(w, r, instance, claims)
	if !ok {
		return
	}
	session.mu.Lock()
	state := session.state()
	session.mu.Unlock()
	writeJSON(w, http.StatusOK, state)
}

func (s *Server) handleUploadChunk(w http.ResponseWriter, r *http.Request) {
	if !s.cors(w, r, "GET, PUT, DELETE, OPTIONS") {
		return
	}
	instance, ok := s.fileServer(w, r, true)
	if !ok {
		return
	}
	claims, ok := s.uploadClaims(w, r, instance)
	if !ok {
		return
	}
	session, ok := s.uploadSession(w, r, instance, claims)
	if !ok {
		return
	}
	offset, err := strconv.ParseInt(r.URL.Query().Get("offset"), 10, 64)
	if err != nil || offset < 0 {
		writeError(w, http.StatusBadRequest, "invalid_offset", "offset fehlt oder ist ungültig.")
		return
	}
	if !session.mu.TryLock() {
		writeError(w, http.StatusConflict, "upload_busy", "Für diesen Upload läuft bereits eine Anfrage.")
		return
	}
	if session.done {
		session.mu.Unlock()
		writeError(w, http.StatusNotFound, "upload_not_found", "Der Upload ist bereits abgeschlossen.")
		return
	}
	if offset != session.offset {
		state := session.state()
		session.mu.Unlock()
		writeJSON(w, http.StatusConflict, struct {
			errorBody
			UploadState
		}{errorBody{Error: "offset_mismatch", Message: "Der Upload steht an einer anderen Stelle."}, state})
		return
	}
	remaining := session.size - session.offset
	maxChunk := min(remaining, UploadChunkBytes)
	if r.ContentLength > maxChunk {
		session.mu.Unlock()
		writeError(w, http.StatusRequestEntityTooLarge, "chunk_too_large", "Das Teilstück ist zu groß.")
		return
	}
	file, err := os.OpenFile(session.temp, os.O_WRONLY, 0)
	if err != nil {
		session.mu.Unlock()
		writeError(w, http.StatusNotFound, "upload_not_found", "Der Upload existiert nicht oder ist abgelaufen.")
		return
	}
	written, copyErr := io.Copy(&offsetWriter{file: file, offset: session.offset}, io.LimitReader(r.Body, maxChunk+1))
	closeErr := file.Close()
	if copyErr == nil && written > maxChunk {
		copyErr = errors.New("Teilstück zu groß")
	}
	if copyErr == nil {
		copyErr = closeErr
	}
	if copyErr != nil {
		// Unvollständiges Teilstück verwerfen; der Browser setzt an der alten Stelle fort.
		_ = os.Truncate(session.temp, session.offset)
		session.mu.Unlock()
		writeError(w, http.StatusBadRequest, "chunk_failed", "Das Teilstück kam nicht vollständig an.")
		return
	}
	session.offset += written
	session.updated = s.uploads.now()
	complete := session.offset == session.size
	state := session.state()
	session.mu.Unlock()
	if complete {
		s.finishUpload(w, r, instance, session, claims)
		return
	}
	writeJSON(w, http.StatusOK, state)
}

// finishUpload verschiebt die fertige Datei ins Volume und meldet sie dem Aktivitätsprotokoll.
func (s *Server) finishUpload(w http.ResponseWriter, r *http.Request, instance *server.Server, session *uploadSession, claims token.Claims) {
	session.mu.Lock()
	session.done = true
	session.mu.Unlock()
	s.uploads.mu.Lock()
	delete(s.uploads.sessions, session.id)
	s.uploads.mu.Unlock()
	entry, err := instance.Files().Place(session.temp, session.target)
	if err != nil {
		_ = os.Remove(session.temp)
		s.writeFileError(w, err)
		return
	}
	s.recordActivity(r, "server:file.upload", instance.UUID(), claims.Subject, map[string]string{
		"path": session.target, "size": strconv.FormatInt(session.size, 10),
	})
	state := session.state()
	state.Offset, state.Complete, state.Entry = session.size, true, &entry
	writeJSON(w, http.StatusOK, state)
}

func (s *Server) handleAbortUpload(w http.ResponseWriter, r *http.Request) {
	if !s.cors(w, r, "GET, PUT, DELETE, OPTIONS") {
		return
	}
	instance, ok := s.lookupServer(w, r)
	if !ok {
		return
	}
	claims, ok := s.uploadClaims(w, r, instance)
	if !ok {
		return
	}
	session, ok := s.uploadSession(w, r, instance, claims)
	if !ok {
		return
	}
	s.uploads.mu.Lock()
	delete(s.uploads.sessions, session.id)
	s.uploads.mu.Unlock()
	session.mu.Lock()
	session.done = true
	_ = os.Remove(session.temp)
	session.mu.Unlock()
	w.WriteHeader(http.StatusNoContent)
}

// handleDownload liefert eine Datei an den Browser. Das Token gilt einmal und nur für diese Datei.
func (s *Server) handleDownload(w http.ResponseWriter, r *http.Request) {
	instance, ok := s.fileServer(w, r, false)
	if !ok {
		return
	}
	if s.opts.Tokens == nil {
		writeError(w, http.StatusServiceUnavailable, "downloads_disabled", "Downloads sind auf dieser Node nicht eingerichtet.")
		return
	}
	claims, err := s.opts.Tokens.Consume(r.Context(), r.URL.Query().Get("token"), instance.UUID(), token.PurposeDownload)
	if err != nil {
		message := "Der Download-Link ist ungültig."
		switch {
		case errors.Is(err, token.ErrExpired):
			message = "Der Download-Link ist abgelaufen."
		case errors.Is(err, token.ErrUsed):
			message = "Der Download-Link wurde bereits verwendet."
		}
		writeError(w, http.StatusUnauthorized, "token_invalid", message)
		return
	}
	if !claims.Has("file.read-content") {
		writeError(w, http.StatusForbidden, "permission_denied", "Keine Berechtigung zum Herunterladen.")
		return
	}
	file, info, err := instance.Files().Open(claims.Path)
	if err != nil {
		s.writeFileError(w, err)
		return
	}
	defer file.Close()
	s.recordActivity(r, "server:file.download", instance.UUID(), claims.Subject, map[string]string{"path": claims.Path})
	header := w.Header()
	header.Set("Content-Type", "application/octet-stream")
	header.Set("Content-Disposition", mime.FormatMediaType("attachment", map[string]string{"filename": info.Name()}))
	header.Set("Content-Security-Policy", "default-src 'none'; sandbox")
	http.ServeContent(w, r, "", info.ModTime(), file)
}

func (s *Server) recordActivity(r *http.Request, event, serverUUID, user string, properties map[string]string) {
	if s.opts.Activity == nil {
		return
	}
	s.opts.Activity.Add(panel.Activity{
		Event: event, Server: serverUUID, User: user, IP: clientAddress(r), At: time.Now().UTC(), Properties: properties,
	})
}

type offsetWriter struct {
	file   *os.File
	offset int64
}

func (w *offsetWriter) Write(p []byte) (int, error) {
	n, err := w.file.WriteAt(p, w.offset)
	w.offset += int64(n)
	return n, err
}

func newUploadID() string {
	buf := make([]byte, 16)
	_, _ = rand.Read(buf)
	return hex.EncodeToString(buf)
}
