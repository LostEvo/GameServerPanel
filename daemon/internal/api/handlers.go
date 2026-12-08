package api

import (
	"math"
	"net/http"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/lostevo/gameserverpanel/daemon/internal/docker"
	"github.com/lostevo/gameserverpanel/daemon/internal/metrics"
	"github.com/lostevo/gameserverpanel/daemon/internal/version"
)

// SystemInfo ist die Antwort von GET /api/system (daemonSystemSchema in packages/shared).
type SystemInfo struct {
	Version       string        `json:"version"`
	APIVersion    int           `json:"apiVersion"`
	OS            string        `json:"os"`
	Kernel        string        `json:"kernel"`
	Architecture  string        `json:"architecture"`
	CPUModel      string        `json:"cpuModel"`
	CPUThreads    int           `json:"cpuThreads"`
	MemoryTotal   uint64        `json:"memoryTotal"`
	DiskTotal     uint64        `json:"diskTotal"`
	UptimeSeconds float64       `json:"uptimeSeconds"`
	Docker        docker.Status `json:"docker"`
}

// MetricsResponse ist die Antwort von GET /api/metrics (daemonMetricsSchema in packages/shared).
type MetricsResponse struct {
	IntervalSeconds int              `json:"intervalSeconds"`
	Samples         []metrics.Sample `json:"samples"`
}

type healthResponse struct {
	Status     string `json:"status"`
	APIVersion int    `json:"apiVersion"`
	// OriginAllowed gibt es nur bei Anfragen aus dem Browser (mit Origin): Darf die Konsole von dort aus
	// verbinden? Damit erklärt das Panel, warum eine WebSocket-Verbindung scheitert.
	OriginAllowed *bool `json:"originAllowed,omitempty"`
}

// handleHealth braucht keinen Token und darf von jeder Seite gelesen werden (CORS); die Antwort enthält
// nichts Vertrauliches.
func (s *Server) handleHealth(w http.ResponseWriter, r *http.Request) {
	response := healthResponse{Status: "ok", APIVersion: version.APIVersion}
	if origin := strings.ToLower(r.Header.Get("Origin")); origin != "" {
		allowed := origin == s.panelOrigin()
		response.OriginAllowed = &allowed
		w.Header().Set("Access-Control-Allow-Origin", "*")
	}
	writeJSON(w, http.StatusOK, response)
}

func (s *Server) handleSystem(w http.ResponseWriter, r *http.Request) {
	h := s.opts.Host
	memoryTotal, _, err := h.Memory()
	if err != nil {
		s.internalError(w, "Arbeitsspeicher nicht lesbar", err)
		return
	}
	diskTotal, _, err := h.Statfs(s.opts.Config.System.DataDirectory)
	if err != nil {
		s.internalError(w, "Speicherplatz nicht lesbar", err)
		return
	}
	uptime, err := h.UptimeSeconds()
	if err != nil {
		s.internalError(w, "Laufzeit nicht lesbar", err)
		return
	}
	kernel, err := h.Kernel()
	if err != nil {
		s.internalError(w, "Kernel-Version nicht lesbar", err)
		return
	}
	dockerStatus, err := s.opts.Docker.Status(r.Context())
	if err != nil {
		s.opts.Logger.Warn("Docker nicht erreichbar", "error", err)
		dockerStatus = docker.Status{}
	}
	dockerStatus.Version = truncate(dockerStatus.Version, 64)
	writeJSON(w, http.StatusOK, SystemInfo{
		Version:       truncate(s.opts.Version, 32),
		APIVersion:    version.APIVersion,
		OS:            truncate(h.OSName(), 128),
		Kernel:        truncate(kernel, 128),
		Architecture:  truncate(h.Architecture, 32),
		CPUModel:      truncate(h.CPUModel(), 191),
		CPUThreads:    max(1, h.Threads()),
		MemoryTotal:   memoryTotal,
		DiskTotal:     diskTotal,
		UptimeSeconds: math.Round(uptime),
		Docker:        dockerStatus,
	})
}

func (s *Server) handleMetrics(w http.ResponseWriter, r *http.Request) {
	var since time.Time
	if raw := r.URL.Query().Get("since"); raw != "" {
		parsed, err := time.Parse(time.RFC3339Nano, raw)
		if err != nil {
			writeError(w, http.StatusBadRequest, "invalid_since", "since muss ein ISO-8601-Zeitpunkt sein.")
			return
		}
		since = parsed
	}
	writeJSON(w, http.StatusOK, MetricsResponse{
		IntervalSeconds: int(metrics.Interval / time.Second),
		Samples:         s.opts.Metrics.Since(since),
	})
}

func (s *Server) internalError(w http.ResponseWriter, message string, err error) {
	s.opts.Logger.Error(message, "error", err)
	writeError(w, http.StatusInternalServerError, "internal", message+".")
}

// truncate kürzt auf höchstens limit Zeichen, ohne UTF-8-Zeichen zu zerschneiden.
func truncate(value string, limit int) string {
	if utf8.RuneCountInString(value) <= limit {
		return value
	}
	runes := []rune(value)
	return string(runes[:limit])
}
