package server

import "sync"

// ring speichert die letzten Zeilen einer Ausgabe.
type ring struct {
	mu    sync.Mutex
	lines []string
	size  int
	next  int
	full  bool
}

func newRing(size int) *ring {
	return &ring{lines: make([]string, size), size: size}
}

func (r *ring) add(line string) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.lines[r.next] = line
	r.next = (r.next + 1) % r.size
	if r.next == 0 {
		r.full = true
	}
}

func (r *ring) reset() {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.next = 0
	r.full = false
	clear(r.lines)
}

// snapshot liefert höchstens limit Zeilen, älteste zuerst.
func (r *ring) snapshot(limit int) []string {
	r.mu.Lock()
	defer r.mu.Unlock()
	// Nie nil: die API liefert sonst null statt einer leeren Liste.
	all := make([]string, 0, min(limit, len(r.lines)))
	if r.full {
		all = append(append(all, r.lines[r.next:]...), r.lines[:r.next]...)
	} else {
		all = append(all, r.lines[:r.next]...)
	}
	if len(all) > limit {
		all = all[len(all)-limit:]
	}
	return all
}
