package server

import (
	"bufio"
	"compress/gzip"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"log/slog"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"sync"
	"time"
)

const (
	consoleLogPrefix = "console-"
	consoleLogSuffix = ".log"
	gzipSuffix       = ".gz"
	dateLayout       = "2006-01-02"
	// maxConsoleLogBytes begrenzt die Logdatei eines Tages, damit ein Server mit endloser Ausgabe die
	// Platte der Node nicht füllt.
	maxConsoleLogBytes = 64 * 1024 * 1024
	// MaxLogLines: höchstens so viele Zeilen liefert ReadLog.
	MaxLogLines = 5000
)

var (
	datePattern    = regexp.MustCompile(`^\d{4}-\d{2}-\d{2}$`)
	logFilePattern = regexp.MustCompile(`^console-(\d{4}-\d{2}-\d{2})\.log(\.gz)?$`)
	// ErrLogNotFound: für diesen Tag gibt es kein Log.
	ErrLogNotFound = errors.New("Log nicht gefunden")
)

// consoleLog schreibt alle Konsolenzeilen mit Uhrzeit in eine Datei pro Tag (Zeitzone der Node). Ältere
// Tage werden komprimiert.
type consoleLog struct {
	dir    string
	loc    *time.Location
	now    func() time.Time
	logger *slog.Logger

	mu        sync.Mutex
	file      *os.File
	date      string
	written   int64
	truncated bool
	failed    bool
	closed    bool
}

func newConsoleLog(dir string, loc *time.Location, now func() time.Time, logger *slog.Logger) *consoleLog {
	return &consoleLog{dir: dir, loc: loc, now: now, logger: logger}
}

func (l *consoleLog) write(line string) {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.closed {
		return
	}
	now := l.now().In(l.loc)
	date := now.Format(dateLayout)
	if l.file == nil || date != l.date {
		l.rotateLocked(date)
		if l.file == nil {
			return
		}
	}
	if l.truncated {
		return
	}
	entry := now.Format("15:04:05") + " " + line + "\n"
	if l.written+int64(len(entry)) > maxConsoleLogBytes {
		l.truncated = true
		entry = now.Format("15:04:05") + " " + systemPrefix + "Log für heute zu groß, weitere Ausgabe wird nicht gespeichert.\n"
	}
	n, err := io.WriteString(l.file, entry)
	l.written += int64(n)
	if err != nil && !l.failed {
		l.failed = true
		l.logger.Warn("Konsolen-Log nicht geschrieben", "error", err)
	}
}

// rotateLocked schließt die Datei des alten Tages, komprimiert sie im Hintergrund und öffnet die neue.
func (l *consoleLog) rotateLocked(date string) {
	if l.file != nil {
		_ = l.file.Close()
		old := filepath.Join(l.dir, consoleLogPrefix+l.date+consoleLogSuffix)
		go func() {
			if err := compressFile(old); err != nil && !errors.Is(err, fs.ErrNotExist) {
				l.logger.Warn("Konsolen-Log nicht komprimiert", "file", old, "error", err)
			}
		}()
		l.file = nil
	}
	l.date = date
	l.truncated = false
	l.failed = false
	if err := os.MkdirAll(l.dir, 0o750); err != nil {
		l.logger.Warn("Log-Verzeichnis nicht angelegt", "error", err)
		return
	}
	path := filepath.Join(l.dir, consoleLogPrefix+date+consoleLogSuffix)
	file, err := os.OpenFile(path, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o640)
	if err != nil {
		l.logger.Warn("Konsolen-Log nicht geöffnet", "file", path, "error", err)
		return
	}
	info, err := file.Stat()
	if err == nil {
		l.written = info.Size()
		l.truncated = l.written >= maxConsoleLogBytes
	}
	l.file = file
}

// close schließt die Datei; danach wird nichts mehr geschrieben.
func (l *consoleLog) close() {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.closed = true
	if l.file != nil {
		_ = l.file.Close()
		l.file = nil
	}
}

// today ist das Datum der Datei, die gerade geschrieben wird.
func (l *consoleLog) today() string {
	return l.now().In(l.loc).Format(dateLayout)
}

// compressMu verhindert, dass Tageswechsel und Wartung dieselbe Datei gleichzeitig komprimieren.
var compressMu sync.Mutex

// compressFile ersetzt path durch path.gz; ist die gz-Datei schon da, wird nur das Original gelöscht.
func compressFile(path string) error {
	compressMu.Lock()
	defer compressMu.Unlock()
	return compressFileLocked(path)
}

func compressFileLocked(path string) error {
	target := path + gzipSuffix
	if _, err := os.Stat(target); err == nil {
		return os.Remove(path)
	}
	source, err := os.Open(path)
	if err != nil {
		return err
	}
	defer source.Close()
	temporary := target + ".tmp"
	output, err := os.OpenFile(temporary, os.O_CREATE|os.O_TRUNC|os.O_WRONLY, 0o640)
	if err != nil {
		return err
	}
	writer := gzip.NewWriter(output)
	if _, err := io.Copy(writer, source); err != nil {
		writer.Close()
		output.Close()
		os.Remove(temporary)
		return err
	}
	if err := writer.Close(); err != nil {
		output.Close()
		os.Remove(temporary)
		return err
	}
	if err := output.Close(); err != nil {
		os.Remove(temporary)
		return err
	}
	if err := os.Rename(temporary, target); err != nil {
		os.Remove(temporary)
		return err
	}
	return os.Remove(path)
}

// LogFile beschreibt das Konsolen-Log eines Tages.
type LogFile struct {
	Date       string `json:"date"`
	Size       int64  `json:"size"`
	Compressed bool   `json:"compressed"`
}

// LogPage ist das Ergebnis einer Suche in einem Tages-Log.
type LogPage struct {
	Date string `json:"date"`
	// Lines sind die letzten passenden Zeilen, älteste zuerst.
	Lines []string `json:"lines"`
	// Matches zählt alle passenden Zeilen; Truncated meldet, dass nur die letzten geliefert werden.
	Matches   int  `json:"matches"`
	Truncated bool `json:"truncated"`
}

// LogQuery filtert ein Tages-Log.
type LogQuery struct {
	// Text muss (ohne Beachtung der Groß- und Kleinschreibung) in der Zeile vorkommen.
	Text string
	// SystemOnly liefert nur Meldungen des Daemons (Start, Stopp, Abstürze) und die Ausgabe der Installation.
	SystemOnly bool
	Limit      int
}

func (s *Server) logDirectory() string {
	return filepath.Join(s.env.LogsDir, s.uuid)
}

// ListLogs liefert die vorhandenen Tages-Logs, neueste zuerst.
func (s *Server) ListLogs() ([]LogFile, error) {
	entries, err := os.ReadDir(s.logDirectory())
	if errors.Is(err, fs.ErrNotExist) {
		return []LogFile{}, nil
	}
	if err != nil {
		return nil, err
	}
	byDate := map[string]LogFile{}
	for _, entry := range entries {
		match := logFilePattern.FindStringSubmatch(entry.Name())
		if match == nil || entry.IsDir() {
			continue
		}
		info, err := entry.Info()
		if err != nil {
			continue
		}
		file := LogFile{Date: match[1], Size: info.Size(), Compressed: match[2] != ""}
		// Während der Komprimierung gibt es kurz beide Dateien; die unkomprimierte ist maßgeblich.
		if existing, ok := byDate[file.Date]; ok && !existing.Compressed {
			continue
		}
		byDate[file.Date] = file
	}
	files := make([]LogFile, 0, len(byDate))
	for _, file := range byDate {
		files = append(files, file)
	}
	slices.SortFunc(files, func(a, b LogFile) int { return strings.Compare(b.Date, a.Date) })
	return files, nil
}

// OpenLog öffnet das Log eines Tages zum Lesen, komprimierte Dateien bereits entpackt.
func (s *Server) OpenLog(date string) (io.ReadCloser, error) {
	if !datePattern.MatchString(date) {
		return nil, ErrLogNotFound
	}
	base := filepath.Join(s.logDirectory(), consoleLogPrefix+date+consoleLogSuffix)
	if file, err := os.Open(base); err == nil {
		return file, nil
	}
	file, err := os.Open(base + gzipSuffix)
	if errors.Is(err, fs.ErrNotExist) {
		return nil, ErrLogNotFound
	}
	if err != nil {
		return nil, err
	}
	reader, err := gzip.NewReader(file)
	if err != nil {
		file.Close()
		return nil, fmt.Errorf("Log beschädigt: %w", err)
	}
	return &gzipFile{Reader: reader, file: file}, nil
}

type gzipFile struct {
	*gzip.Reader
	file *os.File
}

func (g *gzipFile) Close() error {
	return errors.Join(g.Reader.Close(), g.file.Close())
}

// ReadLog durchsucht das Log eines Tages und liefert die letzten passenden Zeilen.
func (s *Server) ReadLog(date string, query LogQuery) (LogPage, error) {
	limit := query.Limit
	if limit <= 0 || limit > MaxLogLines {
		limit = MaxLogLines
	}
	reader, err := s.OpenLog(date)
	if err != nil {
		return LogPage{}, err
	}
	defer reader.Close()
	needle := strings.ToLower(query.Text)
	last := newRing(limit)
	page := LogPage{Date: date}
	scanner := bufio.NewScanner(reader)
	scanner.Buffer(make([]byte, 64*1024), 1024*1024)
	for scanner.Scan() {
		line := scanner.Text()
		if query.SystemOnly && !isSystemLogLine(line) {
			continue
		}
		if needle != "" && !strings.Contains(strings.ToLower(line), needle) {
			continue
		}
		page.Matches++
		last.add(line)
	}
	if err := scanner.Err(); err != nil {
		return LogPage{}, fmt.Errorf("Log nicht lesbar: %w", err)
	}
	page.Lines = last.snapshot(limit)
	page.Truncated = page.Matches > len(page.Lines)
	return page, nil
}

// isSystemLogLine erkennt Zeilen "hh:mm:ss [GSP] …".
func isSystemLogLine(line string) bool {
	_, rest, ok := strings.Cut(line, " ")
	return ok && (strings.HasPrefix(rest, systemPrefix) || strings.HasPrefix(rest, installLogPrefix))
}

// maintainLogs komprimiert Logs vergangener Tage (falls der Daemon dazu nicht kam) und löscht Logs,
// die älter als retentionDays sind.
func maintainLogs(dir, today string, retentionDays int, loc *time.Location) error {
	entries, err := os.ReadDir(dir)
	if errors.Is(err, fs.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	todayTime, err := time.ParseInLocation(dateLayout, today, loc)
	if err != nil {
		return err
	}
	cutoff := todayTime.AddDate(0, 0, -(retentionDays - 1)).Format(dateLayout)
	compressMu.Lock()
	defer compressMu.Unlock()
	var errs []error
	for _, entry := range entries {
		name := entry.Name()
		path := filepath.Join(dir, name)
		if strings.HasSuffix(name, gzipSuffix+".tmp") {
			errs = append(errs, os.Remove(path))
			continue
		}
		match := logFilePattern.FindStringSubmatch(name)
		if match == nil {
			continue
		}
		date, compressed := match[1], match[2] != ""
		switch {
		case date < cutoff:
			errs = append(errs, os.Remove(path))
		case !compressed && date < today:
			errs = append(errs, compressFileLocked(path))
		}
	}
	return errors.Join(errs...)
}
