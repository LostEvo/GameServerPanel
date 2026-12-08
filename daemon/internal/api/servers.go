package api

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strings"
	"time"

	"github.com/lostevo/gameserverpanel/daemon/internal/server"
)

// maxConfigBytes begrenzt eine Server-Konfiguration (Install-Skripte inklusive).
const maxConfigBytes = 4 << 20

// ServerList ist die Antwort von GET /api/servers (daemonServerListSchema in packages/shared).
type ServerList struct {
	Servers []server.Snapshot `json:"servers"`
}

// ServerDetail ist die Antwort von GET /api/servers/{uuid} (daemonServerDetailSchema).
type ServerDetail struct {
	server.Snapshot
	Console []string `json:"console"`
}

// InstallLog ist die Antwort von GET /api/servers/{uuid}/install-log (daemonInstallLogSchema).
type InstallLog struct {
	Running bool     `json:"running"`
	Lines   []string `json:"lines"`
}

func (s *Server) writeServerError(w http.ResponseWriter, err error) {
	var serverErr *server.Error
	if errors.As(err, &serverErr) {
		writeError(w, serverErr.Status, serverErr.Code, serverErr.Message)
		return
	}
	s.internalError(w, "Aktion fehlgeschlagen", err)
}

func (s *Server) lookupServer(w http.ResponseWriter, r *http.Request) (*server.Server, bool) {
	instance, err := s.opts.Servers.Get(r.PathValue("uuid"))
	if err != nil {
		s.writeServerError(w, err)
		return nil, false
	}
	return instance, true
}

// readJSON liest einen JSON-Body mit Größenlimit; unbekannte Felder sind ein Fehler.
func readJSON(w http.ResponseWriter, r *http.Request, limit int64, target any) bool {
	data, err := io.ReadAll(http.MaxBytesReader(w, r.Body, limit))
	if err != nil {
		writeError(w, http.StatusRequestEntityTooLarge, "body_too_large", "Anfrage ist zu groß.")
		return false
	}
	decoder := json.NewDecoder(bytes.NewReader(data))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(target); err != nil {
		writeError(w, http.StatusBadRequest, "invalid_body", "Ungültiger Inhalt: "+err.Error())
		return false
	}
	return true
}

func (s *Server) handleListServers(w http.ResponseWriter, _ *http.Request) {
	list := ServerList{Servers: []server.Snapshot{}}
	for _, instance := range s.opts.Servers.List() {
		list.Servers = append(list.Servers, instance.Snapshot())
	}
	writeJSON(w, http.StatusOK, list)
}

func (s *Server) handleGetServer(w http.ResponseWriter, r *http.Request) {
	instance, ok := s.lookupServer(w, r)
	if !ok {
		return
	}
	writeJSON(w, http.StatusOK, ServerDetail{Snapshot: instance.Snapshot(), Console: instance.Console(500)})
}

func (s *Server) handlePutServer(w http.ResponseWriter, r *http.Request) {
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
	if cfg.UUID != r.PathValue("uuid") {
		writeError(w, http.StatusUnprocessableEntity, "invalid_config", "uuid im Pfad und in der Konfiguration unterscheiden sich.")
		return
	}
	created, err := s.opts.Servers.Put(cfg)
	if err != nil {
		s.internalError(w, "Konfiguration nicht gespeichert", err)
		return
	}
	instance, err := s.opts.Servers.Get(cfg.UUID)
	if err != nil {
		s.writeServerError(w, err)
		return
	}
	if cfg.Suspended {
		s.closeSessions(cfg.UUID, nil)
	}
	status := http.StatusOK
	if created {
		status = http.StatusCreated
	}
	writeJSON(w, status, instance.Snapshot())
}

func (s *Server) handleDeleteServer(w http.ResponseWriter, r *http.Request) {
	if s.opts.Transfers != nil {
		// Ein Transfer, der gleich endet, darf zu Ende laufen; danach räumt Release seine Reste auf.
		ctx, cancel := context.WithTimeout(r.Context(), 30*time.Second)
		err := s.opts.Transfers.Release(ctx, r.PathValue("uuid"))
		cancel()
		if err != nil {
			s.writeServerError(w, err)
			return
		}
	}
	if err := s.opts.Servers.Delete(r.Context(), r.PathValue("uuid")); err != nil {
		s.writeServerError(w, err)
		return
	}
	s.closeSessions(r.PathValue("uuid"), nil)
	if s.opts.Imports != nil {
		if err := s.opts.Imports.Delete(r.PathValue("uuid")); err != nil {
			s.opts.Logger.Warn("Import-Eintrag des gelöschten Servers nicht entfernt", "server", r.PathValue("uuid"), "error", err)
		}
	}
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) handleInstallServer(w http.ResponseWriter, r *http.Request) {
	instance, ok := s.lookupServer(w, r)
	if !ok {
		return
	}
	var body struct {
		Reinstall bool `json:"reinstall"`
	}
	if !readJSON(w, r, 1024, &body) {
		return
	}
	if err := instance.Install(body.Reinstall); err != nil {
		s.writeServerError(w, err)
		return
	}
	w.WriteHeader(http.StatusAccepted)
}

func (s *Server) handleInstallLog(w http.ResponseWriter, r *http.Request) {
	instance, ok := s.lookupServer(w, r)
	if !ok {
		return
	}
	writeJSON(w, http.StatusOK, InstallLog{Running: instance.Snapshot().Installing, Lines: instance.InstallLog(2000)})
}

func (s *Server) handlePower(w http.ResponseWriter, r *http.Request) {
	instance, ok := s.lookupServer(w, r)
	if !ok {
		return
	}
	var body struct {
		Action string `json:"action"`
	}
	if !readJSON(w, r, 1024, &body) {
		return
	}
	var err error
	switch body.Action {
	case "start":
		err = instance.Start()
	case "stop":
		err = instance.Stop()
	case "restart":
		err = instance.Restart()
	case "kill":
		err = instance.Kill()
	default:
		writeError(w, http.StatusBadRequest, "invalid_body", "action muss start, stop, restart oder kill sein.")
		return
	}
	if err != nil {
		s.writeServerError(w, err)
		return
	}
	w.WriteHeader(http.StatusAccepted)
}

func (s *Server) handleCommand(w http.ResponseWriter, r *http.Request) {
	instance, ok := s.lookupServer(w, r)
	if !ok {
		return
	}
	var body struct {
		Command string `json:"command"`
	}
	if !readJSON(w, r, 8192, &body) {
		return
	}
	command := strings.TrimRight(body.Command, "\r\n")
	if command == "" || len(command) > 4000 || strings.ContainsAny(command, "\r\n") {
		writeError(w, http.StatusBadRequest, "invalid_body", "command muss eine Zeile mit 1–4000 Zeichen sein.")
		return
	}
	if err := instance.SendCommand(command); err != nil {
		s.writeServerError(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
