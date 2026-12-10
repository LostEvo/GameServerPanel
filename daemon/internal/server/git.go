package server

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"time"

	"github.com/lostevo/gameserverpanel/daemon/internal/gitsync"
)

// gitRepoTimeout begrenzt Abgleich und Download je Repository.
const gitRepoTimeout = 10 * time.Minute

// gitProgressInterval: so oft schreibt der Abgleich seinen Zwischenstand in die Konsole.
var gitProgressInterval = 2 * time.Second

// gitProgress zählt geladene Bytes sowie entpackte Dateien und Bytes eines Downloads (Download und
// Entpacken laufen gleichzeitig als Datenstrom). Der Anteil stammt aus der ersten verfügbaren Quelle:
// Archivgröße von GitHub (Content-Length), Dateiliste des Commits (TreeSize) oder die Archivgröße des
// letzten Abgleichs als Schätzung.
type gitProgress struct {
	reader   io.Reader
	bytes    atomic.Int64
	files    atomic.Int64
	unpacked atomic.Int64

	// archiveTotal: Archivgröße laut GitHub (exakt) oder vom letzten Abgleich (estimate); ≤ 0 = unbekannt
	archiveTotal int64
	estimate     bool
	// tree: Umfang laut Dateiliste; gilt, wenn tree.Files > 0 und archiveTotal unbekannt
	tree gitsync.TreeSize
}

func (p *gitProgress) Read(b []byte) (int, error) {
	n, err := p.reader.Read(b)
	p.bytes.Add(int64(n))
	return n, err
}

// FileDone (files.EntryProgress) zählt jede Datei im übernommenen Teil des Archivs.
func (p *gitProgress) FileDone(size int64) {
	p.files.Add(1)
	p.unpacked.Add(max(size, 0))
}

// formatMiB zeigt Byte als MB mit einer Nachkommastelle (deutsches Komma), unter 1 MB als KB.
func formatMiB(bytes int64) string {
	if bytes < 1024*1024 {
		return fmt.Sprintf("%d KB", (bytes+1023)/1024)
	}
	return strings.Replace(fmt.Sprintf("%.1f MB", float64(bytes)/(1024*1024)), ".", ",", 1)
}

// line beschreibt den Stand, z. B. "12,4 MB von 30,0 MB (41 %), 213 Dateien".
func (p *gitProgress) line() string {
	loaded := p.bytes.Load()
	files := p.files.Load()
	switch {
	case p.archiveTotal > 0 && !p.estimate:
		percent := min(loaded*100/p.archiveTotal, 100)
		return fmt.Sprintf("%s von %s (%d %%), %d Dateien", formatMiB(loaded), formatMiB(p.archiveTotal), percent, files)
	case p.tree.Files > 0:
		unpacked := p.unpacked.Load()
		var percent int64
		if p.tree.Bytes > 0 {
			percent = unpacked * 100 / p.tree.Bytes
		} else {
			percent = files * 100 / p.tree.Files
		}
		return fmt.Sprintf("%s von %s entpackt (%d %%), %d von %d Dateien", formatMiB(unpacked), formatMiB(p.tree.Bytes),
			min(percent, 100), files, p.tree.Files)
	case p.archiveTotal > 0:
		// Schätzung: Das Repository kann seit dem letzten Mal gewachsen sein, darum nie 100 % vor dem Ende.
		percent := min(loaded*100/p.archiveTotal, 99)
		return fmt.Sprintf("%s von ca. %s (%d %%), %d Dateien", formatMiB(loaded), formatMiB(p.archiveTotal), percent, files)
	}
	return fmt.Sprintf("%s geladen, %d Dateien", formatMiB(loaded), files)
}

// reportGitProgress schreibt bis zum Ende von ctx regelmäßig den Zwischenstand in die Konsole.
func (s *Server) reportGitProgress(ctx context.Context, repository string, progress *gitProgress) {
	ticker := time.NewTicker(gitProgressInterval)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			s.systemLine("GitHub %s: %s …", repository, progress.line())
		}
	}
}

// gitState ist der gemerkte Stand eines Repositories: geholter Commit und Größe des Archivs (für die
// geschätzte Fortschrittsanzeige beim nächsten Mal). Ältere Daemons speicherten nur den Commit als Text.
type gitState struct {
	Commit       string `json:"commit"`
	ArchiveBytes int64  `json:"archiveBytes,omitempty"`
}

func (g *gitState) UnmarshalJSON(data []byte) error {
	var commit string
	if err := json.Unmarshal(data, &commit); err == nil {
		*g = gitState{Commit: commit}
		return nil
	}
	type plain gitState
	var value plain
	if err := json.Unmarshal(data, &value); err != nil {
		return err
	}
	*g = gitState(value)
	return nil
}

func (s *Server) gitStatePath() string {
	return filepath.Join(s.env.GitStateDir, s.uuid+".json")
}

// loadGitState liest den zuletzt geholten Stand (Repository-ID → Commit und Archivgröße).
func (s *Server) loadGitState() map[string]gitState {
	state := map[string]gitState{}
	if s.env.GitStateDir == "" {
		return state
	}
	data, err := os.ReadFile(s.gitStatePath())
	if err != nil {
		return state
	}
	if err := json.Unmarshal(data, &state); err != nil {
		return map[string]gitState{}
	}
	return state
}

func (s *Server) saveGitState(state map[string]gitState) error {
	if s.env.GitStateDir == "" {
		return nil
	}
	if err := os.MkdirAll(s.env.GitStateDir, 0o700); err != nil {
		return err
	}
	data, err := json.Marshal(state)
	if err != nil {
		return err
	}
	return writeFileAtomic(s.gitStatePath(), data, 0o600)
}

// syncRepos holt vor dem Start den aktuellen Stand aller verbundenen Repositories. Fehler halten den Start
// nicht auf: Der Server läuft dann mit dem bisherigen Stand, Konsole und Panel erfahren den Grund.
func (s *Server) syncRepos(ctx context.Context, cfg Config) {
	if len(cfg.Git) == 0 || s.env.Git == nil {
		return
	}
	state := s.loadGitState()
	next := map[string]gitState{}
	results := make([]GitResult, 0, len(cfg.Git))
	for _, repo := range cfg.Git {
		result, current := s.syncRepo(ctx, repo, state[repo.ID])
		if current.Commit != "" {
			next[repo.ID] = current
		}
		results = append(results, result)
	}
	// Nur noch verbundene Repositories behalten
	if err := s.saveGitState(next); err != nil {
		s.logger().Warn("GitHub-Stand nicht gespeichert", "error", err)
	}
	go s.reportGit(s.uuid, results)
}

// syncRepo gleicht ein Repository ab und liefert das Ergebnis für das Panel sowie den zu merkenden Stand.
func (s *Server) syncRepo(ctx context.Context, repo gitsync.Repo, previousState gitState) (GitResult, gitState) {
	ctx, cancel := context.WithTimeout(ctx, gitRepoTimeout)
	defer cancel()
	previous := previousState.Commit
	result := GitResult{ID: repo.ID, Commit: previous}
	fail := func(err error) (GitResult, gitState) {
		result.Error = err.Error()
		result.At = s.env.Now()
		s.systemLine("GitHub %s: %v. Der Server startet mit dem bisherigen Stand.", repo.Repository, err)
		return result, previousState
	}
	sha, err := s.env.Git.Resolve(ctx, repo)
	if err != nil {
		return fail(err)
	}
	// Fehlt der Ordner (z. B. gelöscht), wird er neu geholt, auch wenn sich der Commit nicht geändert hat.
	info, statErr := s.files.Info(repo.Path, false)
	if sha == previous && statErr == nil && info.IsDir() {
		s.systemLine("GitHub %s: aktuell (%s).", repo.Repository, shortSHA(sha))
		result.At = s.env.Now()
		return result, previousState
	}
	if repo.Source != "" {
		s.systemLine("GitHub %s: hole %s aus %s nach %s …", repo.Repository, shortSHA(sha), displayPath(repo.Source), displayPath(repo.Path))
	} else {
		s.systemLine("GitHub %s: hole %s nach %s …", repo.Repository, shortSHA(sha), displayPath(repo.Path))
	}
	body, err := s.env.Git.Download(ctx, repo, sha)
	if err != nil {
		return fail(err)
	}
	defer body.Close()
	progress := &gitProgress{reader: body}
	if sized, ok := body.(gitsync.Sized); ok {
		progress.archiveTotal = sized.Size()
	}
	if progress.archiveTotal <= 0 {
		// GitHub nennt die Größe meist nicht: Dateiliste des Commits, sonst die Größe vom letzten Mal.
		tree, err := s.env.Git.TreeSize(ctx, repo, sha)
		switch {
		case err == nil && tree.Files > 0:
			progress.tree = tree
		case previousState.ArchiveBytes > 0:
			progress.archiveTotal = previousState.ArchiveBytes
			progress.estimate = true
		}
		if err != nil {
			s.logger().Debug("GitHub-Dateiliste nicht verfügbar", "repository", repo.Repository, "error", err)
		}
	}
	reportCtx, stopReport := context.WithCancel(ctx)
	reported := make(chan struct{})
	go func() {
		defer close(reported)
		s.reportGitProgress(reportCtx, repo.Repository, progress)
	}()
	extracted, err := s.files.ExtractTarGzProgress(ctx, progress, repo.Path, 1, repo.Source, repo.Clean, progress)
	stopReport()
	<-reported
	if err != nil {
		if errors.Is(err, context.DeadlineExceeded) {
			err = errors.New("Zeitlimit beim Herunterladen überschritten")
		}
		return fail(err)
	}
	if extracted.Skipped > 0 {
		s.systemLine("GitHub %s: %d Einträge übergangen (Symlinks, gesperrte oder ungültige Pfade).", repo.Repository, extracted.Skipped)
	}
	s.systemLine("GitHub %s: auf %s aktualisiert (%s, %d Dateien).", repo.Repository, shortSHA(sha),
		formatMiB(progress.bytes.Load()), progress.files.Load())
	result.Commit = sha
	result.Changed = true
	result.At = s.env.Now()
	return result, gitState{Commit: sha, ArchiveBytes: progress.bytes.Load()}
}

func shortSHA(sha string) string {
	if len(sha) > 7 {
		return sha[:7]
	}
	return sha
}

func displayPath(path string) string {
	if len(path) > 0 && path[0] == '/' {
		return path
	}
	return "/" + path
}

// reportGit meldet die Ergebnisse mit Wiederholungen wie bei Abstürzen.
func (s *Server) reportGit(uuid string, results []GitResult) {
	if s.env.Reporter == nil || len(results) == 0 {
		return
	}
	delay := 2 * time.Second
	for attempt := 1; attempt <= reportAttempts; attempt++ {
		ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
		err := s.env.Reporter.ReportGit(ctx, uuid, results)
		cancel()
		if err == nil {
			return
		}
		s.logger().Warn("GitHub-Abgleich nicht gemeldet", "attempt", attempt, "error", err)
		if attempt < reportAttempts {
			time.Sleep(delay)
			delay *= 2
		}
	}
}
