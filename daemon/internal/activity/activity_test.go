package activity

import (
	"context"
	"errors"
	"io"
	"log/slog"
	"strconv"
	"sync"
	"testing"
	"time"

	"github.com/lostevo/gameserverpanel/daemon/internal/panel"
)

type fakeSender struct {
	mu      sync.Mutex
	batches [][]panel.Activity
	err     error
	// during läuft innerhalb von ReportActivity, etwa um gleichzeitige Add-Aufrufe nachzustellen.
	during func()
}

func (f *fakeSender) ReportActivity(_ context.Context, events []panel.Activity) error {
	if f.during != nil {
		f.during()
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.err != nil {
		return f.err
	}
	f.batches = append(f.batches, events)
	return nil
}

func (f *fakeSender) sent() []string {
	f.mu.Lock()
	defer f.mu.Unlock()
	var names []string
	for _, batch := range f.batches {
		for _, entry := range batch {
			names = append(names, entry.User)
		}
	}
	return names
}

func entry(i int) panel.Activity {
	return panel.Activity{Event: "server:console.command", User: strconv.Itoa(i), At: time.Unix(int64(i), 0)}
}

func quiet() *slog.Logger { return slog.New(slog.NewTextHandler(io.Discard, nil)) }

func TestFlushSendsInBatches(t *testing.T) {
	sender := &fakeSender{}
	queue := NewQueue(sender, quiet())
	for i := range 250 {
		queue.Add(entry(i))
	}
	queue.Flush(context.Background())
	if len(sender.batches) != 3 || len(sender.batches[0]) != batchSize || len(sender.batches[2]) != 50 || queue.Pending() != 0 {
		t.Fatalf("Stapel: %d, offen %d", len(sender.batches), queue.Pending())
	}
	if names := sender.sent(); names[0] != "0" || names[249] != "249" {
		t.Errorf("Reihenfolge: %v … %v", names[0], names[249])
	}
}

func TestFlushKeepsEntriesOnTemporaryFailure(t *testing.T) {
	sender := &fakeSender{err: errors.New("connection refused")}
	queue := NewQueue(sender, quiet())
	queue.Add(entry(1))
	queue.Flush(context.Background())
	if queue.Pending() != 1 {
		t.Fatal("Eintrag ging bei Netzfehler verloren")
	}
	sender.err = &panel.Error{Status: 503, Message: "Service Unavailable"}
	queue.Flush(context.Background())
	if queue.Pending() != 1 {
		t.Fatal("Eintrag ging bei 503 verloren")
	}
	sender.err = nil
	queue.Flush(context.Background())
	if queue.Pending() != 0 || len(sender.sent()) != 1 {
		t.Errorf("nach Erholung: offen %d", queue.Pending())
	}
}

func TestFlushDropsRejectedBatch(t *testing.T) {
	sender := &fakeSender{err: &panel.Error{Status: 422, Message: "invalid"}}
	queue := NewQueue(sender, quiet())
	queue.Add(entry(1))
	queue.Flush(context.Background())
	if queue.Pending() != 0 {
		t.Error("abgelehnter Stapel blockiert die Warteschlange")
	}
}

func TestQueueDropsOldestWhenFull(t *testing.T) {
	sender := &fakeSender{}
	queue := NewQueue(sender, quiet())
	for i := range maxQueued + 10 {
		queue.Add(entry(i))
	}
	if queue.Pending() != maxQueued {
		t.Fatalf("offen: %d", queue.Pending())
	}
	queue.Flush(context.Background())
	if names := sender.sent(); names[0] != "10" || len(names) != maxQueued {
		t.Errorf("erster gemeldeter Eintrag %s, %d gesamt", names[0], len(names))
	}
}

func TestFlushAccountsForEntriesDroppedWhileSending(t *testing.T) {
	sender := &fakeSender{}
	queue := NewQueue(sender, quiet())
	for i := range maxQueued {
		queue.Add(entry(i))
	}
	once := sync.Once{}
	sender.during = func() {
		// Während der erste Stapel unterwegs ist, kommen 30 neue Einträge; die ältesten 30 fallen weg.
		once.Do(func() {
			for i := maxQueued; i < maxQueued+30; i++ {
				queue.Add(entry(i))
			}
		})
	}
	queue.Flush(context.Background())
	names := sender.sent()
	seen := map[string]int{}
	for _, name := range names {
		seen[name]++
	}
	for name, count := range seen {
		if count > 1 {
			t.Fatalf("Eintrag %s %d-mal gemeldet", name, count)
		}
	}
	for i := 100; i < maxQueued+30; i++ {
		if seen[strconv.Itoa(i)] != 1 {
			t.Fatalf("Eintrag %d fehlt", i)
		}
	}
}

func TestRunFlushesOnWakeAndShutdown(t *testing.T) {
	sender := &fakeSender{}
	queue := NewQueue(sender, quiet())
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() {
		queue.Run(ctx)
		close(done)
	}()
	for i := range batchSize {
		queue.Add(entry(i))
	}
	deadline := time.Now().Add(2 * time.Second)
	for len(sender.sent()) < batchSize && time.Now().Before(deadline) {
		time.Sleep(5 * time.Millisecond)
	}
	if len(sender.sent()) != batchSize {
		t.Fatal("voller Stapel wurde nicht sofort gemeldet")
	}
	queue.Add(entry(500))
	cancel()
	<-done
	if len(sender.sent()) != batchSize+1 {
		t.Error("Rest beim Beenden nicht gemeldet")
	}
}
