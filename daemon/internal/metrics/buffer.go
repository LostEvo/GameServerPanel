// Package metrics misst die Auslastung der Node jede Minute und puffert die Werte für 24 Stunden.
package metrics

import (
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"sort"
	"sync"
	"time"
)

// Interval ist der Abstand zwischen zwei Messungen (DAEMON_METRIC_INTERVAL_SECONDS im Panel).
const Interval = time.Minute

// Capacity entspricht 24 Stunden Minutenwerten (DAEMON_METRIC_BUFFER_HOURS im Panel).
const Capacity = 24 * 60

// Sample ist ein Minutenwert im Format von GET /api/metrics.
type Sample struct {
	TS        time.Time `json:"ts"`
	CPU       float64   `json:"cpu"`
	MemUsed   uint64    `json:"memUsed"`
	MemTotal  uint64    `json:"memTotal"`
	DiskUsed  uint64    `json:"diskUsed"`
	DiskTotal uint64    `json:"diskTotal"`
	// NetRx und NetTx sind die in diesem Intervall übertragenen Byte.
	NetRx uint64 `json:"netRx"`
	NetTx uint64 `json:"netTx"`
}

// Buffer hält die letzten Capacity Werte in aufsteigender Zeitfolge; sicher für parallelen Zugriff.
type Buffer struct {
	mu      sync.RWMutex
	samples []Sample
}

// NewBuffer erzeugt einen leeren Puffer.
func NewBuffer() *Buffer {
	return &Buffer{samples: make([]Sample, 0, Capacity)}
}

// Add hängt einen Wert an. Werte, die nicht neuer als der letzte sind, werden verworfen
// (z. B. nach einer Zeitumstellung der Systemuhr), damit die Reihe streng aufsteigend bleibt.
func (b *Buffer) Add(sample Sample) bool {
	b.mu.Lock()
	defer b.mu.Unlock()
	if n := len(b.samples); n > 0 && !sample.TS.After(b.samples[n-1].TS) {
		return false
	}
	if len(b.samples) == Capacity {
		copy(b.samples, b.samples[1:])
		b.samples = b.samples[:Capacity-1]
	}
	b.samples = append(b.samples, sample)
	return true
}

// Since liefert alle Werte mit ts > since (bei Nullzeit alle) als Kopie.
func (b *Buffer) Since(since time.Time) []Sample {
	b.mu.RLock()
	defer b.mu.RUnlock()
	start := sort.Search(len(b.samples), func(i int) bool { return b.samples[i].TS.After(since) })
	result := make([]Sample, len(b.samples)-start)
	copy(result, b.samples[start:])
	return result
}

// Len ist die Zahl gepufferter Werte.
func (b *Buffer) Len() int {
	b.mu.RLock()
	defer b.mu.RUnlock()
	return len(b.samples)
}

// Save schreibt den Puffer atomar (temporäre Datei + rename), damit ein Neustart keine Lücke reißt.
func (b *Buffer) Save(path string) error {
	data, err := json.Marshal(b.Since(time.Time{}))
	if err != nil {
		return err
	}
	tmp, err := os.CreateTemp(filepath.Dir(path), ".metrics-*.json")
	if err != nil {
		return err
	}
	defer os.Remove(tmp.Name())
	if _, err := tmp.Write(data); err != nil {
		tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	return os.Rename(tmp.Name(), path)
}

// Load liest einen gespeicherten Puffer und übernimmt nur Werte aus den letzten 24 Stunden.
// Eine fehlende Datei ist kein Fehler.
func (b *Buffer) Load(path string, now time.Time) (int, error) {
	data, err := os.ReadFile(path)
	if errors.Is(err, fs.ErrNotExist) {
		return 0, nil
	}
	if err != nil {
		return 0, err
	}
	var stored []Sample
	if err := json.Unmarshal(data, &stored); err != nil {
		return 0, fmt.Errorf("%s: %w", path, err)
	}
	oldest := now.Add(-Capacity * Interval)
	loaded := 0
	for _, sample := range stored {
		if sample.TS.After(oldest) && !sample.TS.After(now) && b.Add(sample) {
			loaded++
		}
	}
	return loaded, nil
}
