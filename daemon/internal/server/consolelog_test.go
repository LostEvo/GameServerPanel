package server

import (
	"compress/gzip"
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

type testClock struct {
	mu  sync.Mutex
	now time.Time
}

func (c *testClock) Now() time.Time {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.now
}

func (c *testClock) Set(t time.Time) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.now = t
}

func readGzip(t *testing.T, path string) string {
	t.Helper()
	file, err := os.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer file.Close()
	reader, err := gzip.NewReader(file)
	if err != nil {
		t.Fatal(err)
	}
	data, err := io.ReadAll(reader)
	if err != nil {
		t.Fatal(err)
	}
	return string(data)
}

func waitForFile(t *testing.T, path string) {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		if _, err := os.Stat(path); err == nil {
			return
		}
		time.Sleep(5 * time.Millisecond)
	}
	t.Fatalf("%s fehlt", path)
}

func TestConsoleLogRotationAndRead(t *testing.T) {
	dir := t.TempDir()
	berlin, err := time.LoadLocation("Europe/Berlin")
	if err != nil {
		t.Fatal(err)
	}
	// 22:59:58 UTC ist 23:59:58 in Berlin: der Tageswechsel richtet sich nach der Zeitzone der Node.
	clock := &testClock{now: time.Date(2026, 12, 5, 22, 59, 58, 0, time.UTC)}
	log := newConsoleLog(dir, berlin, clock.Now, slog.New(slog.NewTextHandler(io.Discard, nil)))
	log.write("Server startet")
	log.write(systemPrefix + "Server abgestürzt (Exit-Code 1).")
	log.write(installLogPrefix + "apt-get install curl")
	clock.Set(time.Date(2026, 12, 5, 23, 0, 1, 0, time.UTC))
	log.write("Neuer Tag")
	log.close()
	log.write("nach dem Schließen")

	waitForFile(t, filepath.Join(dir, "console-2026-12-05.log.gz"))
	if got := readGzip(t, filepath.Join(dir, "console-2026-12-05.log.gz")); got != "23:59:58 Server startet\n23:59:58 [GSP] Server abgestürzt (Exit-Code 1).\n23:59:58 [Installation] apt-get install curl\n" {
		t.Errorf("gestern: %q", got)
	}
	today, _ := os.ReadFile(filepath.Join(dir, "console-2026-12-06.log"))
	if string(today) != "00:00:01 Neuer Tag\n" {
		t.Errorf("heute: %q", today)
	}

	s := &Server{uuid: "x", env: &Env{LogsDir: filepath.Dir(dir)}}
	s.uuid = filepath.Base(dir)
	files, err := s.ListLogs()
	if err != nil || len(files) != 2 || files[0].Date != "2026-12-06" || files[0].Compressed || !files[1].Compressed {
		t.Fatalf("Liste: %+v %v", files, err)
	}
	page, err := s.ReadLog("2026-12-05", LogQuery{SystemOnly: true})
	if err != nil || page.Matches != 2 || !strings.Contains(page.Lines[0], "abgestürzt") || !strings.Contains(page.Lines[1], "apt-get") {
		t.Errorf("nur System und Installation: %+v %v", page, err)
	}
	page, err = s.ReadLog("2026-12-05", LogQuery{Text: "SERVER", Limit: 1})
	if err != nil || page.Matches != 2 || len(page.Lines) != 1 || !page.Truncated || !strings.Contains(page.Lines[0], "abgestürzt") {
		t.Errorf("Suche mit Limit: %+v %v", page, err)
	}
	for _, date := range []string{"2026-12-07", "../../etc/passwd", "2026-12-0"} {
		if _, err := s.ReadLog(date, LogQuery{}); err != ErrLogNotFound {
			t.Errorf("%q: %v", date, err)
		}
	}
}

func TestConsoleLogSizeLimit(t *testing.T) {
	dir := t.TempDir()
	clock := &testClock{now: time.Date(2026, 12, 6, 10, 0, 0, 0, time.UTC)}
	path := filepath.Join(dir, "console-2026-12-06.log")
	if err := os.WriteFile(path, []byte(strings.Repeat("x", maxConsoleLogBytes-20)), 0o640); err != nil {
		t.Fatal(err)
	}
	log := newConsoleLog(dir, time.UTC, clock.Now, slog.New(slog.NewTextHandler(io.Discard, nil)))
	log.write("passt nicht mehr hinein, weil die Datei fast voll ist")
	log.write("verworfen")
	log.close()
	data, _ := os.ReadFile(path)
	tail := string(data[maxConsoleLogBytes-20:])
	if !strings.Contains(tail, "zu groß") || strings.Contains(tail, "verworfen") {
		t.Errorf("Ende: %q", tail)
	}
}

func TestMaintainLogs(t *testing.T) {
	dir := t.TempDir()
	for _, name := range []string{
		"console-2026-11-20.log.gz", // älter als 14 Tage
		"console-2026-11-23.log.gz", // genau 14 Tage inklusive heute: bleibt
		"console-2026-12-05.log",    // gestern, nicht komprimiert
		"console-2026-12-06.log",    // heute
		"console-2026-12-04.log.gz.tmp",
		"install.log",
	} {
		if err := os.WriteFile(filepath.Join(dir, name), []byte("zeile\n"), 0o640); err != nil {
			t.Fatal(err)
		}
	}
	if err := maintainLogs(dir, "2026-12-06", 14, time.UTC); err != nil {
		t.Fatal(err)
	}
	entries, _ := os.ReadDir(dir)
	var names []string
	for _, entry := range entries {
		names = append(names, entry.Name())
	}
	want := "console-2026-11-23.log.gz console-2026-12-05.log.gz console-2026-12-06.log install.log"
	if strings.Join(names, " ") != want {
		t.Errorf("Dateien: %v", names)
	}
	if got := readGzip(t, filepath.Join(dir, "console-2026-12-05.log.gz")); got != "zeile\n" {
		t.Errorf("Inhalt: %q", got)
	}
}

func TestMetricRecorder(t *testing.T) {
	recorder := newMetricRecorder()
	minute := time.Date(2026, 12, 6, 10, 0, 0, 0, time.UTC)
	recorder.flush(minute) // ohne Werte: kein Eintrag
	recorder.add(ContainerStats{CPU: 100, Memory: 100, NetRx: 1000, NetTx: 100}, 5)
	recorder.add(ContainerStats{CPU: 50, Memory: 300, NetRx: 1500, NetTx: 300}, 6)
	recorder.flush(minute.Add(time.Minute))
	// Zähler springen zurück (neuer Container): der neue Stand zählt vollständig
	recorder.add(ContainerStats{CPU: 10, Memory: 10, NetRx: 200, NetTx: 20}, 7)
	recorder.flush(minute.Add(2 * time.Minute))

	all := recorder.since(time.Time{})
	if len(all) != 2 {
		t.Fatalf("Werte: %+v", all)
	}
	first := all[0]
	if first.CPU != 75 || first.MemUsed != 200 || first.DiskUsed != 6 || first.NetRx != 500 || first.NetTx != 200 {
		t.Errorf("erste Minute: %+v", first)
	}
	if all[1].NetRx != 200 || all[1].NetTx != 20 {
		t.Errorf("nach Zählersprung: %+v", all[1])
	}
	if got := recorder.since(minute.Add(time.Minute)); len(got) != 1 {
		t.Errorf("since: %+v", got)
	}
	for i := range MetricHistoryLength + 5 {
		recorder.add(ContainerStats{CPU: 1}, 0)
		recorder.flush(minute.Add(time.Duration(i+3) * time.Minute))
	}
	if got := recorder.since(time.Time{}); len(got) != MetricHistoryLength {
		t.Errorf("Puffer: %d", len(got))
	}
}

func TestBusDropsSlowSubscribers(t *testing.T) {
	b := newBus()
	fast := b.subscribe()
	slow := b.subscribe()
	// Der schnelle Abonnent liest jedes Ereignis sofort (synchron, damit er auf langsamen Runnern nicht
	// selbst zurückfällt); der langsame liest nichts und läuft über.
	for range subscriptionBuffer + 1 {
		b.publish(Event{Type: EventConsole, Line: "x"})
		<-fast.Events()
	}
	for range slow.Events() {
	}
	if !slow.Lagged() {
		t.Error("langsamer Abonnent nicht als Lagged markiert")
	}
	if b.count() != 1 {
		t.Errorf("Abonnenten: %d", b.count())
	}
	fast.Close()
	fast.Close()
	b.shutdown(Event{Type: EventDeleted})
	late := b.subscribe()
	if _, open := <-late.Events(); open {
		t.Error("Abonnement nach shutdown ist offen")
	}
}
