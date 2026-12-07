package server

import (
	"context"
	"sync"
	"time"
)

// ContainerStats ist ein Messwert der Container-Engine.
type ContainerStats struct {
	// CPU in Prozent eines Kerns (200 = zwei Kerne voll ausgelastet).
	CPU float64
	// Memory ist der genutzte Arbeitsspeicher ohne Seitencache, MemoryLimit die Grenze des Containers.
	Memory      uint64
	MemoryLimit uint64
	// NetRx und NetTx sind Zählerstände seit dem Start des Containers.
	NetRx uint64
	NetTx uint64
}

// Stats sind die Live-Werte eines laufenden Servers (daemonServerStatsSchema in packages/shared).
type Stats struct {
	CPU              float64 `json:"cpu"`
	MemoryBytes      int64   `json:"memoryBytes"`
	MemoryLimitBytes int64   `json:"memoryLimitBytes"`
	NetRxBytes       int64   `json:"netRxBytes"`
	NetTxBytes       int64   `json:"netTxBytes"`
	DiskBytes        int64   `json:"diskBytes"`
	UptimeSeconds    int64   `json:"uptimeSeconds"`
}

// MetricSample ist das Minutenmittel eines Servers (daemonServerMetricSampleSchema in packages/shared).
// NetRx und NetTx sind die in dieser Minute übertragenen Byte.
type MetricSample struct {
	TS       time.Time `json:"ts"`
	CPU      float64   `json:"cpu"`
	MemUsed  int64     `json:"memUsed"`
	DiskUsed int64     `json:"diskUsed"`
	NetRx    int64     `json:"netRx"`
	NetTx    int64     `json:"netTx"`
}

// MetricHistoryLength: Minutenwerte der letzten 24 Stunden.
const MetricHistoryLength = 24 * 60

// metricRecorder mittelt die Sekundenwerte eines Servers zu Minutenwerten.
type metricRecorder struct {
	mu sync.Mutex
	// laufende Minute
	count     int
	cpuSum    float64
	memSum    float64
	disk      int64
	rx, tx    int64
	lastRx    uint64
	lastTx    uint64
	hasLast   bool
	history   []MetricSample
	historyAt int
	full      bool
}

func newMetricRecorder() *metricRecorder {
	return &metricRecorder{history: make([]MetricSample, MetricHistoryLength)}
}

// add nimmt einen Sekundenwert auf. Springen die Netzwerkzähler zurück (neuer Container), zählt der neue
// Stand vollständig zur laufenden Minute.
func (r *metricRecorder) add(stats ContainerStats, disk int64) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.count++
	r.cpuSum += stats.CPU
	r.memSum += float64(stats.Memory)
	r.disk = disk
	if r.hasLast && stats.NetRx >= r.lastRx && stats.NetTx >= r.lastTx {
		r.rx += int64(stats.NetRx - r.lastRx)
		r.tx += int64(stats.NetTx - r.lastTx)
	} else if r.hasLast {
		r.rx += int64(stats.NetRx)
		r.tx += int64(stats.NetTx)
	}
	r.lastRx, r.lastTx, r.hasLast = stats.NetRx, stats.NetTx, true
}

// resetCounters vergisst die Zählerstände, etwa wenn der Container endet.
func (r *metricRecorder) resetCounters() {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.hasLast = false
}

// flush schließt die Minute ab, die bei minute beginnt. Ohne Sekundenwerte (Server aus) entsteht kein
// Minutenwert.
func (r *metricRecorder) flush(minute time.Time) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.count == 0 {
		return
	}
	r.history[r.historyAt] = MetricSample{
		TS:       minute.UTC(),
		CPU:      r.cpuSum / float64(r.count),
		MemUsed:  int64(r.memSum / float64(r.count)),
		DiskUsed: r.disk,
		NetRx:    r.rx,
		NetTx:    r.tx,
	}
	r.historyAt = (r.historyAt + 1) % len(r.history)
	if r.historyAt == 0 {
		r.full = true
	}
	r.count, r.cpuSum, r.memSum, r.rx, r.tx = 0, 0, 0, 0, 0
}

// since liefert alle Minutenwerte nach since, älteste zuerst.
func (r *metricRecorder) since(since time.Time) []MetricSample {
	r.mu.Lock()
	defer r.mu.Unlock()
	ordered := make([]MetricSample, 0, len(r.history))
	if r.full {
		ordered = append(append(ordered, r.history[r.historyAt:]...), r.history[:r.historyAt]...)
	} else {
		ordered = append(ordered, r.history[:r.historyAt]...)
	}
	result := make([]MetricSample, 0, len(ordered))
	for _, sample := range ordered {
		if sample.TS.After(since) {
			result = append(result, sample)
		}
	}
	return result
}

// Metrics liefert die Minutenwerte des Servers nach since.
func (s *Server) Metrics(since time.Time) []MetricSample {
	return s.metrics.since(since)
}

// LastStats liefert die letzten Live-Werte; ok ist false, wenn der Server nicht läuft.
func (s *Server) LastStats() (Stats, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.state == StateOffline || s.lastStats == nil {
		return Stats{}, false
	}
	return *s.lastStats, true
}

// collectStats liest die Messwerte des Containers, bis ctx endet oder der Container stoppt.
func (s *Server) collectStats(ctx context.Context) {
	defer s.metrics.resetCounters()
	err := s.env.Runtime.StreamStats(ctx, s.containerName(), func(sample ContainerStats) {
		s.mu.Lock()
		if s.state == StateOffline {
			s.mu.Unlock()
			return
		}
		stats := Stats{
			CPU:              sample.CPU,
			MemoryBytes:      int64(sample.Memory),
			MemoryLimitBytes: int64(sample.MemoryLimit),
			NetRxBytes:       int64(sample.NetRx),
			NetTxBytes:       int64(sample.NetTx),
			DiskBytes:        s.diskBytes,
		}
		if !s.startedAt.IsZero() {
			stats.UptimeSeconds = int64(s.env.Now().Sub(s.startedAt) / time.Second)
		}
		s.lastStats = &stats
		disk := s.diskBytes
		s.mu.Unlock()
		s.metrics.add(sample, disk)
		s.events.publish(Event{Type: EventStats, Stats: stats})
	})
	if err != nil && ctx.Err() == nil {
		s.logger().Debug("Messwerte nicht mehr lesbar", "error", err)
	}
}

// startStatsLocked beginnt das Messen; vorherige Messungen werden beendet.
func (s *Server) startStatsLocked(startedAt time.Time) {
	if s.statsCancel != nil {
		s.statsCancel()
	}
	ctx, cancel := context.WithCancel(context.Background())
	s.statsCancel = cancel
	s.startedAt = startedAt
	go s.collectStats(ctx)
}

// stopStatsLocked beendet das Messen.
func (s *Server) stopStatsLocked() {
	if s.statsCancel != nil {
		s.statsCancel()
		s.statsCancel = nil
	}
	s.lastStats = nil
	s.startedAt = time.Time{}
}
