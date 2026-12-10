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

// gitProgress zählt geladene Bytes und geschriebene Dateien eines Downloads (Download und Entpacken
// laufen gleichzeitig als Datenstrom).
type gitProgress struct {
	reader io.Reader
	bytes  atomic.Int64
	files  atomic.Int64
}

func (p *gitProgress) Read(b []byte) (int, error) {
	n, err := p.reader.Read(b)
	p.bytes.Add(int64(n))
	return n, err
}

// files.Progress für die geschriebenen Dateien
func (p *gitProgress) SetTotal(int64)  {}
func (p *gitProgress) Add(delta int64) { p.files.Add(delta) }

// formatMiB zeigt Byte als MB mit einer Nachkommastelle (deutsches Komma), unter 1 MB als KB.
func formatMiB(bytes int64) string {
	if bytes < 1024*1024 {
		return fmt.Sprintf("%d KB", (bytes+1023)/1024)
	}
	return strings.Replace(fmt.Sprintf("%.1f MB", float64(bytes)/(1024*1024)), ".", ",", 1)
}

// line beschreibt den Stand, z. B. "12,4 MB von 30,0 MB (41 %), 213 Dateien".
func (p *gitProgress) line(total int64) string {
	loaded := p.bytes.Load()
	files := p.files.Load()
	if total > 0 {
		percent := min(loaded*100/total, 100)
		return fmt.Sprintf("%s von %s (%d %%), %d Dateien", formatMiB(loaded), formatMiB(total), percent, files)
	}
	return fmt.Sprintf("%s geladen, %d Dateien", formatMiB(loaded), files)
}

// report schreibt bis zum Ende von ctx regelmäßig den Zwischenstand in die Konsole.
func (s *Server) reportGitProgress(ctx context.Context, repository string, progress *gitProgress, total int64) {
	ticker := time.NewTicker(gitProgressInterval)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			s.systemLine("GitHub %s: %s …", repository, progress.line(total))
		}
	}
}

func (s *Server) gitStatePath() string {
	return filepath.Join(s.env.GitStateDir, s.uuid+".json")
}

// loadGitState liest die zuletzt geholten Commits (Repository-ID → Commit).
func (s *Server) loadGitState() map[string]string {
	state := map[string]string{}
	if s.env.GitStateDir == "" {
		return state
	}
	data, err := os.ReadFile(s.gitStatePath())
	if err != nil {
		return state
	}
	if err := json.Unmarshal(data, &state); err != nil {
		return map[string]string{}
	}
	return state
}

func (s *Server) saveGitState(state map[string]string) error {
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
	next := map[string]string{}
	results := make([]GitResult, 0, len(cfg.Git))
	for _, repo := range cfg.Git {
		result := s.syncRepo(ctx, repo, state[repo.ID])
		if result.Commit != "" {
			next[repo.ID] = result.Commit
		}
		results = append(results, result)
	}
	// Nur noch verbundene Repositories behalten
	if err := s.saveGitState(next); err != nil {
		s.logger().Warn("GitHub-Stand nicht gespeichert", "error", err)
	}
	go s.reportGit(s.uuid, results)
}

func (s *Server) syncRepo(ctx context.Context, repo gitsync.Repo, previous string) GitResult {
	ctx, cancel := context.WithTimeout(ctx, gitRepoTimeout)
	defer cancel()
	result := GitResult{ID: repo.ID, Commit: previous}
	fail := func(err error) GitResult {
		result.Error = err.Error()
		result.At = s.env.Now()
		s.systemLine("GitHub %s: %v. Der Server startet mit dem bisherigen Stand.", repo.Repository, err)
		return result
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
		return result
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
	total := int64(-1)
	if sized, ok := body.(gitsync.Sized); ok {
		total = sized.Size()
	}
	progress := &gitProgress{reader: body}
	reportCtx, stopReport := context.WithCancel(ctx)
	reported := make(chan struct{})
	go func() {
		defer close(reported)
		s.reportGitProgress(reportCtx, repo.Repository, progress, total)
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
	return result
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
