package server_test

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/lostevo/gameserverpanel/daemon/internal/server"
)

// collect liest Ereignisse, bis cond erfüllt ist.
func collect(t *testing.T, sub *server.Subscription, what string, cond func(server.Event) bool) []server.Event {
	t.Helper()
	var events []server.Event
	timeout := time.After(5 * time.Second)
	for {
		select {
		case event, open := <-sub.Events():
			if !open {
				t.Fatalf("Abonnement beendet, während auf %s gewartet wurde", what)
			}
			events = append(events, event)
			if cond(event) {
				return events
			}
		case <-timeout:
			t.Fatalf("Zeitüberschreitung: %s", what)
		}
	}
}

func TestEventsStatsAndConsoleLog(t *testing.T) {
	f := newFixture(t)
	instance := f.put(t, testConfig())
	sub, history := instance.SubscribeWithHistory(500, 500)
	defer sub.Close()
	if history.Status.State != server.StateOffline || history.Stats != nil || len(history.Console) != 0 {
		t.Fatalf("Verlauf vor dem Start: %+v", history)
	}

	if err := instance.Start(); err != nil {
		t.Fatal(err)
	}
	events := collect(t, sub, "running", func(e server.Event) bool {
		return e.Type == server.EventStatus && e.Status.State == server.StateRunning
	})
	if events[0].Type != server.EventStatus || events[0].Status.State != server.StateStarting {
		t.Errorf("erstes Ereignis: %+v", events[0])
	}
	sawDone := false
	for _, event := range events {
		if event.Type == server.EventConsole && strings.Contains(event.Line, "Done (") {
			sawDone = true
		}
	}
	if !sawDone {
		t.Error("Konsolenzeile fehlt in den Ereignissen")
	}
	stats := collect(t, sub, "stats", func(e server.Event) bool { return e.Type == server.EventStats })
	last := stats[len(stats)-1].Stats
	if last.CPU != 50 || last.MemoryBytes != 256<<20 || last.MemoryLimitBytes != 1<<30 {
		t.Errorf("Stats: %+v", last)
	}
	if current, ok := instance.LastStats(); !ok || current.MemoryBytes != 256<<20 {
		t.Errorf("LastStats: %+v %v", current, ok)
	}
	// ein zweites Abonnement bekommt den laufenden Zustand im Verlauf
	second, history := instance.SubscribeWithHistory(500, 500)
	second.Close()
	if history.Status.State != server.StateRunning || history.Stats == nil || len(history.Console) == 0 {
		t.Errorf("Verlauf im Betrieb: %+v", history.Status)
	}

	if err := instance.Stop(); err != nil {
		t.Fatal(err)
	}
	collect(t, sub, "offline", func(e server.Event) bool {
		return e.Type == server.EventStatus && e.Status.State == server.StateOffline
	})
	if _, ok := instance.LastStats(); ok {
		t.Error("Stats nach dem Stopp")
	}

	// Sperre wird als Zustand gemeldet
	cfg := testConfig()
	cfg.Suspended = true
	if _, err := f.manager.Put(cfg); err != nil {
		t.Fatal(err)
	}
	collect(t, sub, "gesperrt", func(e server.Event) bool { return e.Type == server.EventStatus && e.Status.Suspended })

	// Konsolen-Log des Tages enthält Ausgabe und Meldungen des Daemons
	files, err := instance.ListLogs()
	if err != nil || len(files) != 1 {
		t.Fatalf("Logs: %+v %v", files, err)
	}
	page, err := instance.ReadLog(files[0].Date, server.LogQuery{})
	if err != nil {
		t.Fatal(err)
	}
	joined := strings.Join(page.Lines, "\n")
	for _, want := range []string{"[GSP] Server wird gestartet", "Done (", "[GSP] Server gestoppt."} {
		if !strings.Contains(joined, want) {
			t.Errorf("Log ohne %q:\n%s", want, joined)
		}
	}

	if err := f.manager.Delete(context.Background(), testUUID); err != nil {
		t.Fatal(err)
	}
	events = nil
	for event := range sub.Events() {
		events = append(events, event)
	}
	if len(events) == 0 || events[len(events)-1].Type != server.EventDeleted || sub.Lagged() {
		t.Errorf("letztes Ereignis nach dem Löschen: %+v", events)
	}
	if _, err := os.Stat(filepath.Join(f.dir, "logs", testUUID)); !os.IsNotExist(err) {
		t.Error("Logs nach dem Löschen vorhanden")
	}
}

func TestInstallEventsAndLog(t *testing.T) {
	f := newFixture(t)
	f.runtime.AddImage("ghcr.io/pterodactyl/installers:alpine")
	instance := f.put(t, testConfig())
	sub := instance.Subscribe()
	defer sub.Close()
	if err := instance.Install(false); err != nil {
		t.Fatal(err)
	}
	collect(t, sub, "Installation läuft", func(e server.Event) bool { return e.Type == server.EventStatus && e.Status.Installing })
	collect(t, sub, "Installationszeile", func(e server.Event) bool {
		return e.Type == server.EventInstall && e.Line == "Installation fertig"
	})
	collect(t, sub, "Installation beendet", func(e server.Event) bool { return e.Type == server.EventStatus && !e.Status.Installing })
	<-f.reporter.Done
	files, _ := instance.ListLogs()
	page, err := instance.ReadLog(files[0].Date, server.LogQuery{Text: "installation fertig"})
	if err != nil || page.Matches != 1 || !strings.Contains(page.Lines[0], "[Installation] Installation fertig") {
		t.Errorf("Install-Zeilen im Konsolen-Log: %+v %v", page, err)
	}
}
