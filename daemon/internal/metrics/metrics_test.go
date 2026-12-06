package metrics

import (
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"strconv"
	"testing"
	"time"

	"github.com/lostevo/gameserverpanel/daemon/internal/host"
)

var base = time.Date(2026, 12, 6, 12, 0, 0, 0, time.UTC)

func sampleAt(minutes int) Sample {
	return Sample{TS: base.Add(time.Duration(minutes) * time.Minute), CPU: float64(minutes)}
}

func TestBufferKeepsOrderAndCapacity(t *testing.T) {
	b := NewBuffer()
	for i := range Capacity + 10 {
		b.Add(sampleAt(i))
	}
	if b.Len() != Capacity {
		t.Fatalf("Len = %d", b.Len())
	}
	all := b.Since(time.Time{})
	if !all[0].TS.Equal(sampleAt(10).TS) || !all[len(all)-1].TS.Equal(sampleAt(Capacity+9).TS) {
		t.Errorf("älteste Werte nicht verdrängt: %v … %v", all[0].TS, all[len(all)-1].TS)
	}
	if b.Add(sampleAt(5)) {
		t.Error("älterer Wert darf nicht angehängt werden")
	}
}

func TestBufferSince(t *testing.T) {
	b := NewBuffer()
	for i := range 5 {
		b.Add(sampleAt(i))
	}
	got := b.Since(sampleAt(2).TS)
	if len(got) != 2 || !got[0].TS.Equal(sampleAt(3).TS) {
		t.Errorf("Since = %v", got)
	}
	if len(b.Since(sampleAt(10).TS)) != 0 {
		t.Error("nichts erwartet")
	}
	got[0].CPU = 99
	if b.Since(sampleAt(2).TS)[0].CPU == 99 {
		t.Error("Since muss eine Kopie liefern")
	}
}

func TestBufferSaveLoad(t *testing.T) {
	path := filepath.Join(t.TempDir(), "metrics.json")
	b := NewBuffer()
	b.Add(Sample{TS: base.Add(-25 * time.Hour)}) // wird beim Laden verworfen
	for i := range 3 {
		b.Add(sampleAt(i))
	}
	if err := b.Save(path); err != nil {
		t.Fatal(err)
	}
	restored := NewBuffer()
	loaded, err := restored.Load(path, base.Add(10*time.Minute))
	if err != nil || loaded != 3 {
		t.Fatalf("Load = %d %v", loaded, err)
	}
	if n, err := NewBuffer().Load(filepath.Join(t.TempDir(), "fehlt.json"), base); n != 0 || err != nil {
		t.Errorf("fehlende Datei: %d %v", n, err)
	}
	if err := os.WriteFile(path, []byte("kaputt"), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := NewBuffer().Load(path, base); err == nil {
		t.Error("Fehler bei kaputter Datei erwartet")
	}
}

// fakeProc schreibt /proc-Dateien, deren Zähler der Test zwischen zwei Messungen ändert.
func fakeProc(t *testing.T, dir string, user, idle, rx, tx uint64) {
	t.Helper()
	files := map[string]string{
		"stat":    "cpu  " + itoa(user) + " 0 0 " + itoa(idle) + " 0 0 0 0 0 0\n",
		"meminfo": "MemTotal: 1000 kB\nMemAvailable: 400 kB\n",
		"net/dev": "h\nh\n  eth0: " + itoa(rx) + " 0 0 0 0 0 0 0 " + itoa(tx) + " 0 0 0 0 0 0 0\n",
	}
	for name, content := range files {
		path := filepath.Join(dir, name)
		if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte(content), 0o644); err != nil {
			t.Fatal(err)
		}
	}
}

func itoa(value uint64) string {
	return strconv.FormatUint(value, 10)
}

func TestCollectorComputesDeltas(t *testing.T) {
	dir := t.TempDir()
	h := &host.Host{
		ProcDir: dir,
		Statfs:  func(string) (uint64, uint64, error) { return 500, 200, nil },
	}
	buffer := NewBuffer()
	c := NewCollector(h, "/", buffer, slog.New(slog.NewTextHandler(io.Discard, nil)))

	if _, err := c.Collect(base); err == nil {
		t.Error("ohne Prime muss Collect fehlschlagen")
	}
	fakeProc(t, dir, 1000, 9000, 5000, 1000)
	if err := c.Prime(); err != nil {
		t.Fatal(err)
	}
	fakeProc(t, dir, 1250, 9750, 65000, 4000)
	sample, err := c.Collect(base.Add(30 * time.Second))
	if err != nil {
		t.Fatal(err)
	}
	want := Sample{TS: base, CPU: 25, MemUsed: 600 * 1024, MemTotal: 1000 * 1024, DiskUsed: 200, DiskTotal: 500, NetRx: 60000, NetTx: 3000}
	if sample != want {
		t.Errorf("Sample = %+v, erwartet %+v", sample, want)
	}
	// Zähler zurückgesetzt (z. B. Schnittstelle neu gestartet): keine riesigen Differenzen.
	fakeProc(t, dir, 1250, 9750, 10, 10)
	sample, err = c.Collect(base.Add(time.Minute))
	if err != nil {
		t.Fatal(err)
	}
	if sample.NetRx != 0 || sample.NetTx != 0 || sample.CPU != 0 {
		t.Errorf("nach Reset: %+v", sample)
	}
	if buffer.Len() != 2 {
		t.Errorf("Puffer = %d", buffer.Len())
	}
}
