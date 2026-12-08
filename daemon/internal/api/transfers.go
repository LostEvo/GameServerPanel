package api

import (
	"context"
	"errors"
	"io"
	"mime/multipart"
	"net/http"
	"strconv"
	"strings"

	"github.com/lostevo/gameserverpanel/daemon/internal/server"
	"github.com/lostevo/gameserverpanel/daemon/internal/token"
	"github.com/lostevo/gameserverpanel/daemon/internal/transfer"
)

// TransferService überträgt Server zwischen Nodes (transfer.Manager).
type TransferService interface {
	Status(uuid string) transfer.Status
	Prepare(cfg server.Config) error
	Receive(ctx context.Context, uuid string, total int64, reader *multipart.Reader) error
	Send(uuid string, request transfer.SendRequest) error
	Abort(ctx context.Context, uuid string) error
	Release(ctx context.Context, uuid string) error
}

func (s *Server) transfersAvailable(w http.ResponseWriter) bool {
	if s.opts.Transfers == nil {
		writeError(w, http.StatusServiceUnavailable, "transfers_disabled", "Transfers sind auf dieser Node nicht eingerichtet.")
		return false
	}
	return true
}

// GET /api/servers/{uuid}/transfer liefert Zustand und Fortschritt (auch für Server, die erst ankommen).
func (s *Server) handleTransferStatus(w http.ResponseWriter, r *http.Request) {
	if !s.transfersAvailable(w) {
		return
	}
	writeJSON(w, http.StatusOK, s.opts.Transfers.Status(r.PathValue("uuid")))
}

// POST /api/servers/{uuid}/transfer {"url", "token", "backups"} sendet den Server an eine andere Node.
func (s *Server) handleTransferSend(w http.ResponseWriter, r *http.Request) {
	if !s.transfersAvailable(w) {
		return
	}
	var body transfer.SendRequest
	if !readJSON(w, r, 64*1024, &body) {
		return
	}
	uuid := r.PathValue("uuid")
	if err := s.opts.Transfers.Send(uuid, body); err != nil {
		s.writeServerError(w, err)
		return
	}
	// Konsole, SFTP und Uploads arbeiten ab jetzt auf einem Server, der umzieht
	s.closeSessions(uuid, nil)
	w.WriteHeader(http.StatusAccepted)
}

// DELETE /api/servers/{uuid}/transfer bricht das Senden ab bzw. gibt den Server auf der Quelle frei.
func (s *Server) handleTransferAbort(w http.ResponseWriter, r *http.Request) {
	if !s.transfersAvailable(w) {
		return
	}
	if err := s.opts.Transfers.Abort(r.Context(), r.PathValue("uuid")); err != nil {
		s.writeServerError(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// POST /api/transfers mit der Server-Konfiguration bereitet diese Node als Ziel vor.
func (s *Server) handleTransferPrepare(w http.ResponseWriter, r *http.Request) {
	if !s.transfersAvailable(w) {
		return
	}
	data, err := io.ReadAll(http.MaxBytesReader(w, r.Body, maxConfigBytes))
	if err != nil {
		writeError(w, http.StatusRequestEntityTooLarge, "body_too_large", "Konfiguration ist zu groß.")
		return
	}
	cfg, err := server.ParseConfig(data)
	if err != nil {
		writeError(w, http.StatusUnprocessableEntity, "invalid_config", err.Error())
		return
	}
	if err := s.opts.Transfers.Prepare(cfg); err != nil {
		s.writeServerError(w, err)
		return
	}
	instance, err := s.opts.Servers.Get(cfg.UUID)
	if err != nil {
		s.writeServerError(w, err)
		return
	}
	writeJSON(w, http.StatusCreated, instance.Snapshot())
}

// POST /api/transfers/{uuid}/archive nimmt die Dateien von der Quell-Node an (multipart, Einmal-Token).
// Die Antwort kommt erst, wenn alles entpackt und geprüft ist.
func (s *Server) handleTransferReceive(w http.ResponseWriter, r *http.Request) {
	if !s.transfersAvailable(w) {
		return
	}
	if s.opts.Tokens == nil {
		writeError(w, http.StatusServiceUnavailable, "transfers_disabled", "Transfers sind auf dieser Node nicht eingerichtet.")
		return
	}
	uuid := r.PathValue("uuid")
	raw, _ := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer ")
	if _, err := s.opts.Tokens.Consume(r.Context(), raw, uuid, token.PurposeTransfer); err != nil {
		message := "Das Token des Transfers ist ungültig."
		switch {
		case errors.Is(err, token.ErrExpired):
			message = "Das Token des Transfers ist abgelaufen."
		case errors.Is(err, token.ErrUsed):
			message = "Das Token des Transfers wurde bereits verwendet."
		}
		writeError(w, http.StatusUnauthorized, "token_invalid", message)
		return
	}
	reader, err := r.MultipartReader()
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid_body", "Erwartet wird multipart/form-data.")
		return
	}
	total, _ := strconv.ParseInt(r.Header.Get(transfer.TotalHeader), 10, 64)
	if err := s.opts.Transfers.Receive(r.Context(), uuid, max(total, 0), reader); err != nil {
		s.writeServerError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"successful": true})
}
