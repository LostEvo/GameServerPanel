package server

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"time"

	"github.com/lostevo/gameserverpanel/daemon/internal/gitsync"
)

// gitRepoTimeout begrenzt Abgleich und Download je Repository.
const gitRepoTimeout = 10 * time.Minute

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
	extracted, err := s.files.ExtractTarGz(ctx, body, repo.Path, 1, repo.Source, repo.Clean)
	if err != nil {
		if errors.Is(err, context.DeadlineExceeded) {
			err = errors.New("Zeitlimit beim Herunterladen überschritten")
		}
		return fail(err)
	}
	if extracted.Skipped > 0 {
		s.systemLine("GitHub %s: %d Einträge übergangen (Symlinks, gesperrte oder ungültige Pfade).", repo.Repository, extracted.Skipped)
	}
	s.systemLine("GitHub %s: auf %s aktualisiert.", repo.Repository, shortSHA(sha))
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
