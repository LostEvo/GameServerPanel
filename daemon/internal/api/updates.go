package api

import (
	"errors"
	"net/http"

	"github.com/lostevo/gameserverpanel/daemon/internal/selfupdate"
)

// UpdateService nimmt Updates des Daemons an (internal/selfupdate).
type UpdateService interface {
	Available() bool
	Status() selfupdate.Status
	Start(manifest selfupdate.Manifest) (selfupdate.Status, error)
}

// UpdateInfo ist die Antwort von GET /api/update (daemonUpdateInfoSchema in packages/shared).
type UpdateInfo struct {
	// Available: Der Update-Dienst ist auf der Node eingerichtet
	Available bool              `json:"available"`
	Version   string            `json:"version"`
	Platform  string            `json:"platform"`
	Status    selfupdate.Status `json:"status"`
}

func (s *Server) updateInfo() UpdateInfo {
	return UpdateInfo{
		Available: s.opts.Updates.Available(),
		Version:   s.opts.Version,
		Platform:  selfupdate.Platform(),
		Status:    s.opts.Updates.Status(),
	}
}

func (s *Server) requireUpdates(w http.ResponseWriter) bool {
	if s.opts.Updates == nil {
		writeError(w, http.StatusNotFound, "update_unavailable", "Updates sind auf dieser Node nicht eingerichtet.")
		return false
	}
	return true
}

func (s *Server) handleUpdateStatus(w http.ResponseWriter, _ *http.Request) {
	if !s.requireUpdates(w) {
		return
	}
	writeJSON(w, http.StatusOK, s.updateInfo())
}

func (s *Server) handleStartUpdate(w http.ResponseWriter, r *http.Request) {
	if !s.requireUpdates(w) {
		return
	}
	var manifest selfupdate.Manifest
	if !readJSON(w, r, 64<<10, &manifest) {
		return
	}
	_, err := s.opts.Updates.Start(manifest)
	switch {
	case err == nil:
		writeJSON(w, http.StatusAccepted, s.updateInfo())
	case errors.Is(err, selfupdate.ErrInvalid):
		writeError(w, http.StatusBadRequest, "invalid_body", err.Error())
	case errors.Is(err, selfupdate.ErrSameVersion):
		writeError(w, http.StatusConflict, "update_same_version", err.Error())
	case errors.Is(err, selfupdate.ErrNoBinary):
		writeError(w, http.StatusConflict, "update_no_binary", err.Error())
	case errors.Is(err, selfupdate.ErrBusy):
		writeError(w, http.StatusConflict, "update_running", err.Error())
	case errors.Is(err, selfupdate.ErrUnavailable):
		writeError(w, http.StatusConflict, "update_unavailable", err.Error())
	default:
		s.internalError(w, "Update nicht gestartet", err)
	}
}
