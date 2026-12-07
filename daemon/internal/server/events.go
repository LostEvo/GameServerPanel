package server

import "sync"

// EventType unterscheidet die Ereignisse eines Servers.
type EventType string

const (
	// EventConsole: eine Zeile der Konsole (Ausgabe des Servers oder Meldung des Daemons).
	EventConsole EventType = "console"
	// EventInstall: eine Zeile der Installation.
	EventInstall EventType = "install"
	// EventStatus: Zustand geändert (Power, Installation, Sperre, Fehler).
	EventStatus EventType = "status"
	// EventStats: neue Messwerte, etwa einmal pro Sekunde, solange der Server läuft.
	EventStats EventType = "stats"
	// EventDeleted: der Server wurde gelöscht; danach kommen keine Ereignisse mehr.
	EventDeleted EventType = "deleted"
)

// Event ist ein Ereignis für Abonnenten (z. B. WebSocket-Verbindungen).
type Event struct {
	Type   EventType
	Line   string
	Status Snapshot
	Stats  Stats
}

// subscriptionBuffer: so viele Ereignisse darf ein Abonnent zurückliegen, bevor er getrennt wird.
const subscriptionBuffer = 2048

// Subscription liefert die Ereignisse eines Servers. Wird Events geschlossen, ohne dass Close aufgerufen
// wurde, kam der Abonnent nicht hinterher (Lagged) oder der Server wurde gelöscht.
type Subscription struct {
	events chan Event
	bus    *bus
	lagged bool
}

// Events ist der Kanal mit den Ereignissen.
func (s *Subscription) Events() <-chan Event { return s.events }

// Lagged meldet, ob der Kanal geschlossen wurde, weil der Abonnent zu langsam war. Erst gültig, nachdem
// Events geschlossen ist.
func (s *Subscription) Lagged() bool {
	s.bus.mu.Lock()
	defer s.bus.mu.Unlock()
	return s.lagged
}

// Close beendet das Abonnement.
func (s *Subscription) Close() {
	s.bus.remove(s, false)
}

// bus verteilt Ereignisse an alle Abonnenten, ohne je zu blockieren: wer nicht hinterherkommt, wird
// getrennt und holt sich beim Wiederverbinden den Verlauf.
type bus struct {
	mu     sync.Mutex
	subs   map[*Subscription]struct{}
	closed bool
}

func newBus() *bus {
	return &bus{subs: map[*Subscription]struct{}{}}
}

func (b *bus) subscribe() *Subscription {
	sub := &Subscription{events: make(chan Event, subscriptionBuffer), bus: b}
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.closed {
		close(sub.events)
		return sub
	}
	b.subs[sub] = struct{}{}
	return sub
}

func (b *bus) remove(sub *Subscription, lagged bool) {
	b.mu.Lock()
	defer b.mu.Unlock()
	if _, ok := b.subs[sub]; !ok {
		return
	}
	delete(b.subs, sub)
	sub.lagged = lagged
	close(sub.events)
}

func (b *bus) publish(event Event) {
	b.mu.Lock()
	defer b.mu.Unlock()
	for sub := range b.subs {
		select {
		case sub.events <- event:
		default:
			delete(b.subs, sub)
			sub.lagged = true
			close(sub.events)
		}
	}
}

// count ist die Zahl der Abonnenten.
func (b *bus) count() int {
	b.mu.Lock()
	defer b.mu.Unlock()
	return len(b.subs)
}

// shutdown schickt ein letztes Ereignis und schließt alle Abonnements.
func (b *bus) shutdown(last Event) {
	b.mu.Lock()
	defer b.mu.Unlock()
	b.closed = true
	for sub := range b.subs {
		select {
		case sub.events <- last:
		default:
		}
		delete(b.subs, sub)
		close(sub.events)
	}
}
