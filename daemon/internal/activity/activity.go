// Package activity sammelt Aktionen von Nutzern im Daemon (z. B. Konsolenbefehle) und meldet sie
// gebündelt an das Aktivitätsprotokoll des Panels.
package activity

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"sync"
	"time"

	"github.com/lostevo/gameserverpanel/daemon/internal/panel"
)

const (
	// FlushInterval: so oft werden gesammelte Einträge gemeldet.
	FlushInterval = 5 * time.Second
	// batchSize: höchstens so viele Einträge pro Meldung (Grenze der Remote-API).
	batchSize = 100
	// maxQueued: mehr Einträge werden nicht zurückgehalten, wenn das Panel nicht erreichbar ist.
	maxQueued = 5000
)

// Sender meldet Einträge an das Panel.
type Sender interface {
	ReportActivity(ctx context.Context, events []panel.Activity) error
}

// Queue sammelt Einträge und meldet sie im Hintergrund.
type Queue struct {
	sender Sender
	logger *slog.Logger

	mu      sync.Mutex
	pending []panel.Activity
	dropped int
	// shifted zählt alle vorn verworfenen Einträge; Flush erkennt daran, wie viele seines Stapels schon
	// fehlen.
	shifted int
	wake    chan struct{}
}

// NewQueue erzeugt die Warteschlange.
func NewQueue(sender Sender, logger *slog.Logger) *Queue {
	return &Queue{sender: sender, logger: logger, wake: make(chan struct{}, 1)}
}

// Add nimmt einen Eintrag auf. Ist die Warteschlange voll, fällt der älteste weg.
func (q *Queue) Add(entry panel.Activity) {
	q.mu.Lock()
	defer q.mu.Unlock()
	if len(q.pending) >= maxQueued {
		q.pending = q.pending[1:]
		q.dropped++
		q.shifted++
	}
	q.pending = append(q.pending, entry)
	if len(q.pending) >= batchSize {
		select {
		case q.wake <- struct{}{}:
		default:
		}
	}
}

// Pending ist die Zahl der noch nicht gemeldeten Einträge.
func (q *Queue) Pending() int {
	q.mu.Lock()
	defer q.mu.Unlock()
	return len(q.pending)
}

// Run meldet alle FlushInterval und beim Beenden die gesammelten Einträge.
func (q *Queue) Run(ctx context.Context) {
	ticker := time.NewTicker(FlushInterval)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			flushCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
			q.Flush(flushCtx)
			cancel()
			return
		case <-ticker.C:
		case <-q.wake:
		}
		q.Flush(ctx)
	}
}

// Flush meldet alle gesammelten Einträge. Bei einem vorübergehenden Fehler bleiben sie für den nächsten
// Versuch; lehnt das Panel den Stapel als ungültig ab, wird er verworfen, damit er die Warteschlange nicht
// dauerhaft blockiert.
func (q *Queue) Flush(ctx context.Context) {
	for {
		q.mu.Lock()
		if q.dropped > 0 {
			q.logger.Warn("Panel nicht erreichbar, älteste Aktivitäten verworfen", "count", q.dropped)
			q.dropped = 0
		}
		batch := append([]panel.Activity(nil), q.pending[:min(len(q.pending), batchSize)]...)
		shiftedBefore := q.shifted
		q.mu.Unlock()
		if len(batch) == 0 {
			return
		}
		if err := q.sender.ReportActivity(ctx, batch); err != nil {
			var failure *panel.Error
			if !errors.As(err, &failure) || (failure.Status != http.StatusBadRequest && failure.Status != http.StatusUnprocessableEntity) {
				q.logger.Warn("Aktivitäten nicht gemeldet", "count", len(batch), "error", err)
				return
			}
			q.logger.Error("Panel lehnt Aktivitäten ab, Einträge verworfen", "count", len(batch), "error", err)
		}
		q.mu.Lock()
		// Während des Meldens kann Add vorn Einträge verworfen haben; die gehörten zu diesem Stapel.
		done := max(0, len(batch)-(q.shifted-shiftedBefore))
		q.pending = q.pending[min(done, len(q.pending)):]
		q.mu.Unlock()
	}
}
