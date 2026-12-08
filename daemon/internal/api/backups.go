package api

import (
	"context"
	"errors"
	"io"
	"mime"
	"net/http"
	"regexp"
	"strconv"

	"github.com/lostevo/gameserverpanel/daemon/internal/backup"
	"github.com/lostevo/gameserverpanel/daemon/internal/panel"
	"github.com/lostevo/gameserverpanel/daemon/internal/server"
	"github.com/lostevo/gameserverpanel/daemon/internal/token"
)

// BackupService erstellt, löscht und spielt Backups zurück (backup.Manager).
type BackupService interface {
	Create(ctx context.Context, serverUUID, backupUUID string) error
	Restore(ctx context.Context, serverUUID, backupUUID string, truncate bool) error
	Delete(ctx context.Context, serverUUID, backupUUID string) error
	Download(ctx context.Context, serverUUID, backupUUID string) (io.ReadCloser, int64, error)
	Jobs(serverUUID string) []backup.JobStatus
}

var backupUUIDPattern = regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`)

func (s *Server) backupsAvailable(w http.ResponseWriter) bool {
	if s.opts.Backups == nil {
		writeError(w, http.StatusServiceUnavailable, "backups_disabled", "Backups sind auf dieser Node nicht eingerichtet.")
		return false
	}
	return true
}

// writeBackupError übersetzt Fehler des Managers; Fehler beim Ziel werden zu 502.
func (s *Server) writeBackupError(w http.ResponseWriter, err error) {
	var panelErr *panel.Error
	switch {
	case errors.Is(err, backup.ErrBusy):
		writeError(w, http.StatusConflict, "backup_running", backup.ErrBusy.Error())
	case errors.Is(err, backup.ErrRestoreRunning):
		writeError(w, http.StatusConflict, "backup_restoring", backup.ErrRestoreRunning.Error())
	case errors.Is(err, backup.ErrMismatch):
		writeError(w, http.StatusNotFound, "backup_not_found", backup.ErrMismatch.Error())
	case errors.Is(err, backup.ErrObjectNotFound):
		writeError(w, http.StatusNotFound, "backup_missing", "Das Backup liegt nicht mehr beim Ziel.")
	case errors.As(err, &panelErr):
		if panelErr.Status == http.StatusNotFound {
			writeError(w, http.StatusNotFound, "backup_not_found", "Das Panel kennt dieses Backup nicht.")
			return
		}
		writeError(w, http.StatusBadGateway, "panel_unavailable", "Das Panel hat die Daten des Backups nicht geliefert.")
	default:
		var serverErr *server.Error
		if errors.As(err, &serverErr) {
			s.writeServerError(w, err)
			return
		}
		s.opts.Logger.Warn("Backup-Ziel nicht erreichbar", "error", err)
		writeError(w, http.StatusBadGateway, "backup_target_failed", "Das Backup-Ziel hat die Anfrage abgelehnt: "+truncateMessage(err.Error()))
	}
}

func truncateMessage(message string) string {
	if len(message) > 300 {
		return message[:300]
	}
	return message
}

func (s *Server) backupPath(w http.ResponseWriter, r *http.Request) (string, string, bool) {
	serverUUID := r.PathValue("uuid")
	backupUUID := r.PathValue("backup")
	if !backupUUIDPattern.MatchString(backupUUID) {
		writeError(w, http.StatusBadRequest, "invalid_backup", "Ungültige Backup-UUID.")
		return "", "", false
	}
	if _, ok := s.lookupServer(w, r); !ok {
		return "", "", false
	}
	return serverUUID, backupUUID, true
}

// GET /api/servers/{uuid}/backups liefert den laufenden Auftrag (Fortschritt).
func (s *Server) handleListBackupJobs(w http.ResponseWriter, r *http.Request) {
	if !s.backupsAvailable(w) {
		return
	}
	instance, ok := s.lookupServer(w, r)
	if !ok {
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"jobs": s.opts.Backups.Jobs(instance.UUID())})
}

// POST /api/servers/{uuid}/backups {"backup": "<uuid>"} startet ein Backup; Ziel und Ausschlüsse holt
// der Daemon beim Panel.
func (s *Server) handleCreateBackup(w http.ResponseWriter, r *http.Request) {
	if !s.backupsAvailable(w) {
		return
	}
	var body struct {
		Backup string `json:"backup"`
	}
	if !readJSON(w, r, 1024, &body) {
		return
	}
	if !backupUUIDPattern.MatchString(body.Backup) {
		writeError(w, http.StatusBadRequest, "invalid_body", "backup muss eine UUID sein.")
		return
	}
	instance, ok := s.lookupServer(w, r)
	if !ok {
		return
	}
	if err := s.opts.Backups.Create(r.Context(), instance.UUID(), body.Backup); err != nil {
		s.writeBackupError(w, err)
		return
	}
	w.WriteHeader(http.StatusAccepted)
}

// POST /api/servers/{uuid}/backups/{backup}/restore {"truncate": true} spielt ein Backup zurück.
func (s *Server) handleRestoreBackup(w http.ResponseWriter, r *http.Request) {
	if !s.backupsAvailable(w) {
		return
	}
	var body struct {
		Truncate bool `json:"truncate"`
	}
	if !readJSON(w, r, 1024, &body) {
		return
	}
	serverUUID, backupUUID, ok := s.backupPath(w, r)
	if !ok {
		return
	}
	if err := s.opts.Backups.Restore(r.Context(), serverUUID, backupUUID, body.Truncate); err != nil {
		s.writeBackupError(w, err)
		return
	}
	// Datei-Sitzungen würden sonst während des Zurückspielens schreiben
	s.closeSessions(serverUUID, nil)
	w.WriteHeader(http.StatusAccepted)
}

// DELETE /api/servers/{uuid}/backups/{backup} löscht ein Backup beim Ziel.
func (s *Server) handleDeleteBackup(w http.ResponseWriter, r *http.Request) {
	if !s.backupsAvailable(w) {
		return
	}
	serverUUID, backupUUID, ok := s.backupPath(w, r)
	if !ok {
		return
	}
	if err := s.opts.Backups.Delete(r.Context(), serverUUID, backupUUID); err != nil {
		s.writeBackupError(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// GET /api/servers/{uuid}/backups/{backup}/download?token=… lädt ein Backup herunter (Browser, mit
// Einmal-Token des Panels).
func (s *Server) handleDownloadBackup(w http.ResponseWriter, r *http.Request) {
	if !s.backupsAvailable(w) {
		return
	}
	if s.opts.Tokens == nil {
		writeError(w, http.StatusServiceUnavailable, "downloads_disabled", "Downloads sind auf dieser Node nicht eingerichtet.")
		return
	}
	serverUUID, backupUUID, ok := s.backupPath(w, r)
	if !ok {
		return
	}
	claims, err := s.opts.Tokens.Consume(r.Context(), r.URL.Query().Get("token"), serverUUID, token.PurposeBackup)
	if err != nil || claims.Path != backupUUID {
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
	if !claims.Has("backup.download") {
		writeError(w, http.StatusForbidden, "permission_denied", "Keine Berechtigung zum Herunterladen.")
		return
	}
	content, size, err := s.opts.Backups.Download(r.Context(), serverUUID, backupUUID)
	if err != nil {
		s.writeBackupError(w, err)
		return
	}
	defer content.Close()
	s.recordActivity(r, "server:backup.download", serverUUID, claims.Subject, map[string]string{"backup": backupUUID})
	header := w.Header()
	header.Set("Content-Type", "application/gzip")
	header.Set("Content-Disposition", mime.FormatMediaType("attachment", map[string]string{"filename": "backup-" + backupUUID + ".tar.gz"}))
	header.Set("Content-Security-Policy", "default-src 'none'; sandbox")
	if size >= 0 {
		header.Set("Content-Length", strconv.FormatInt(size, 10))
	}
	w.WriteHeader(http.StatusOK)
	if r.Method == http.MethodHead {
		return
	}
	if _, err := io.Copy(w, content); err != nil {
		s.opts.Logger.Warn("Backup-Download abgebrochen", "backup", backupUUID, "error", err)
	}
}
