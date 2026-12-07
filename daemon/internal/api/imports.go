package api

import (
	"context"
	"net/http"

	"github.com/lostevo/gameserverpanel/daemon/internal/pelican"
)

// ImportService verschiebt die Dateien von Servern aus Pelican auf diese Node (pelican.Mover).
type ImportService interface {
	Status(ctx context.Context, uuid string) (pelican.Status, error)
	Start(ctx context.Context, uuid, direction string) (pelican.Status, error)
	Forget(uuid string) error
	Delete(uuid string) error
}

func (s *Server) importsAvailable(w http.ResponseWriter) bool {
	if s.opts.Imports == nil {
		writeError(w, http.StatusNotFound, "import_unavailable", "Der Import ist auf dieser Node nicht eingerichtet.")
		return false
	}
	return true
}

// GET /api/servers/{uuid}/import
func (s *Server) handleImportStatus(w http.ResponseWriter, r *http.Request) {
	if !s.importsAvailable(w) {
		return
	}
	status, err := s.opts.Imports.Status(r.Context(), r.PathValue("uuid"))
	if err != nil {
		s.writeServerError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, status)
}

// POST /api/servers/{uuid}/import {"direction":"import"|"revert"}
func (s *Server) handleImportStart(w http.ResponseWriter, r *http.Request) {
	if !s.importsAvailable(w) {
		return
	}
	var body struct {
		Direction string `json:"direction"`
	}
	if !readJSON(w, r, 1024, &body) {
		return
	}
	if body.Direction != pelican.DirectionImport && body.Direction != pelican.DirectionRevert {
		writeError(w, http.StatusBadRequest, "invalid_body", "direction muss import oder revert sein.")
		return
	}
	uuid := r.PathValue("uuid")
	status, err := s.opts.Imports.Start(r.Context(), uuid, body.Direction)
	if err != nil {
		s.writeServerError(w, err)
		return
	}
	// Datei-Sitzungen arbeiten sonst auf einem Ordner, der gleich verschwindet
	s.closeSessions(uuid, nil)
	writeJSON(w, http.StatusAccepted, status)
}

// DELETE /api/servers/{uuid}/import schließt den Import ab (kein Rückweg mehr).
func (s *Server) handleImportForget(w http.ResponseWriter, r *http.Request) {
	if !s.importsAvailable(w) {
		return
	}
	if err := s.opts.Imports.Forget(r.PathValue("uuid")); err != nil {
		s.writeServerError(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
