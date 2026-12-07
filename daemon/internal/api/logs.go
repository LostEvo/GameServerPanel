package api

import (
	"errors"
	"io"
	"net/http"
	"strconv"
	"time"

	"github.com/lostevo/gameserverpanel/daemon/internal/server"
)

// LogList ist die Antwort von GET /api/servers/{uuid}/logs (daemonLogListSchema in packages/shared).
type LogList struct {
	Files []server.LogFile `json:"files"`
}

// ServerMetricsResponse ist die Antwort von GET /api/metrics/servers (daemonServerMetricsSchema).
type ServerMetricsResponse struct {
	IntervalSeconds int                              `json:"intervalSeconds"`
	Servers         map[string][]server.MetricSample `json:"servers"`
}

const maxLogQueryLength = 200

func (s *Server) handleListLogs(w http.ResponseWriter, r *http.Request) {
	instance, ok := s.lookupServer(w, r)
	if !ok {
		return
	}
	files, err := instance.ListLogs()
	if err != nil {
		s.internalError(w, "Logs nicht lesbar", err)
		return
	}
	writeJSON(w, http.StatusOK, LogList{Files: files})
}

func (s *Server) handleReadLog(w http.ResponseWriter, r *http.Request) {
	instance, ok := s.lookupServer(w, r)
	if !ok {
		return
	}
	query := r.URL.Query()
	text := query.Get("q")
	if len(text) > maxLogQueryLength {
		writeError(w, http.StatusBadRequest, "invalid_query", "Suchbegriff ist zu lang (höchstens 200 Zeichen).")
		return
	}
	limit := server.MaxLogLines
	if raw := query.Get("limit"); raw != "" {
		parsed, err := strconv.Atoi(raw)
		if err != nil || parsed < 1 || parsed > server.MaxLogLines {
			writeError(w, http.StatusBadRequest, "invalid_limit", "limit muss zwischen 1 und 5000 liegen.")
			return
		}
		limit = parsed
	}
	page, err := instance.ReadLog(r.PathValue("date"), server.LogQuery{
		Text:       text,
		SystemOnly: query.Get("system") == "1",
		Limit:      limit,
	})
	if errors.Is(err, server.ErrLogNotFound) {
		writeError(w, http.StatusNotFound, "log_not_found", "Für diesen Tag gibt es kein Log.")
		return
	}
	if err != nil {
		s.internalError(w, "Log nicht lesbar", err)
		return
	}
	writeJSON(w, http.StatusOK, page)
}

func (s *Server) handleDownloadLog(w http.ResponseWriter, r *http.Request) {
	instance, ok := s.lookupServer(w, r)
	if !ok {
		return
	}
	date := r.PathValue("date")
	reader, err := instance.OpenLog(date)
	if errors.Is(err, server.ErrLogNotFound) {
		writeError(w, http.StatusNotFound, "log_not_found", "Für diesen Tag gibt es kein Log.")
		return
	}
	if err != nil {
		s.internalError(w, "Log nicht lesbar", err)
		return
	}
	defer reader.Close()
	w.Header().Set("Content-Type", "text/plain; charset=utf-8")
	w.Header().Set("Content-Disposition", `attachment; filename="console-`+date+`.log"`)
	w.WriteHeader(http.StatusOK)
	if _, err := io.Copy(w, reader); err != nil {
		s.opts.Logger.Debug("Log-Download abgebrochen", "error", err)
	}
}

func (s *Server) handleServerMetrics(w http.ResponseWriter, r *http.Request) {
	var since time.Time
	if raw := r.URL.Query().Get("since"); raw != "" {
		parsed, err := time.Parse(time.RFC3339Nano, raw)
		if err != nil {
			writeError(w, http.StatusBadRequest, "invalid_since", "since muss ein ISO-8601-Zeitpunkt sein.")
			return
		}
		since = parsed
	}
	writeJSON(w, http.StatusOK, ServerMetricsResponse{
		IntervalSeconds: 60,
		Servers:         s.opts.Servers.MetricsSince(since),
	})
}
