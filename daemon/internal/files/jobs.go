package files

import (
	"context"
	"errors"
	"slices"
	"strings"
	"sync"
	"time"
)

// Auftragsarten, die im Hintergrund laufen.
const (
	JobCompress   = "compress"
	JobDecompress = "decompress"
	JobPull       = "pull"
)

// Zustände eines Auftrags.
const (
	JobRunning   = "running"
	JobCompleted = "completed"
	JobFailed    = "failed"
	JobCanceled  = "canceled"
)

const (
	// maxRunningJobs: so viele Aufträge laufen pro Server gleichzeitig.
	maxRunningJobs = 3
	// jobRetention: so lange bleiben beendete Aufträge sichtbar.
	jobRetention = 15 * time.Minute
	// maxKeptJobs: so viele beendete Aufträge merkt sich ein Server höchstens.
	maxKeptJobs = 50
)

// Job ist ein Dateiauftrag (daemonFileJobSchema in packages/shared).
type Job struct {
	ID     string `json:"id"`
	Kind   string `json:"kind"`
	Status string `json:"status"`
	// Source ist Pfad oder Adresse, Target das Ergebnis (Archiv, Zielordner, heruntergeladene Datei).
	Source     string     `json:"source"`
	Target     string     `json:"target"`
	Done       int64      `json:"done"`
	Total      int64      `json:"total"`
	Skipped    int        `json:"skipped"`
	ErrorCode  *string    `json:"errorCode"`
	Error      *string    `json:"error"`
	StartedAt  time.Time  `json:"startedAt"`
	FinishedAt *time.Time `json:"finishedAt"`
}

// JobResult ist das Ergebnis der Arbeit eines Auftrags.
type JobResult struct {
	Target  string
	Skipped int
}

// JobFunc erledigt einen Auftrag; Fortschritt meldet sie über progress.
type JobFunc func(ctx context.Context, progress Progress) (JobResult, error)

type runningJob struct {
	job    Job
	cancel context.CancelFunc
}

type jobRunner struct {
	ctx    context.Context
	cancel context.CancelFunc
	now    func() time.Time

	mu   sync.Mutex
	jobs map[string]*runningJob
}

func newJobRunner() *jobRunner {
	ctx, cancel := context.WithCancel(context.Background())
	return &jobRunner{ctx: ctx, cancel: cancel, now: time.Now, jobs: map[string]*runningJob{}}
}

func (r *jobRunner) cancelAll() {
	r.cancel()
}

// pruneLocked vergisst alte beendete Aufträge.
func (r *jobRunner) pruneLocked() {
	now := r.now()
	var finished []*runningJob
	for id, entry := range r.jobs {
		if entry.job.FinishedAt == nil {
			continue
		}
		if now.Sub(*entry.job.FinishedAt) > jobRetention {
			delete(r.jobs, id)
			continue
		}
		finished = append(finished, entry)
	}
	if len(finished) > maxKeptJobs {
		slices.SortFunc(finished, func(a, b *runningJob) int { return a.job.FinishedAt.Compare(*b.job.FinishedAt) })
		for _, entry := range finished[:len(finished)-maxKeptJobs] {
			delete(r.jobs, entry.job.ID)
		}
	}
}

func (r *jobRunner) start(kind, source, target string, work JobFunc) (Job, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.ctx.Err() != nil {
		return Job{}, ErrClosed
	}
	r.pruneLocked()
	running := 0
	for _, entry := range r.jobs {
		if entry.job.Status == JobRunning {
			running++
		}
	}
	if running >= maxRunningJobs {
		return Job{}, ErrTooManyJobs
	}
	ctx, cancel := context.WithCancel(r.ctx)
	entry := &runningJob{
		job: Job{
			ID: randomID(), Kind: kind, Status: JobRunning, Source: source, Target: target,
			StartedAt: r.now().UTC(),
		},
		cancel: cancel,
	}
	r.jobs[entry.job.ID] = entry
	go r.run(ctx, entry, work)
	return entry.job, nil
}

func (r *jobRunner) run(ctx context.Context, entry *runningJob, work JobFunc) {
	defer entry.cancel()
	result, err := work(ctx, &jobProgress{runner: r, entry: entry})
	r.mu.Lock()
	defer r.mu.Unlock()
	finished := r.now().UTC()
	entry.job.FinishedAt = &finished
	entry.job.Skipped = result.Skipped
	if result.Target != "" {
		entry.job.Target = result.Target
	}
	switch {
	case err == nil:
		entry.job.Status = JobCompleted
		if entry.job.Total > 0 {
			entry.job.Done = entry.job.Total
		}
	case errors.Is(err, context.Canceled):
		entry.job.Status = JobCanceled
	default:
		entry.job.Status = JobFailed
		code, message := "internal", "Der Auftrag ist fehlgeschlagen."
		var known *Error
		if errors.As(err, &known) {
			code, message = known.Code, known.Message
		}
		entry.job.ErrorCode, entry.job.Error = &code, &message
	}
}

type jobProgress struct {
	runner *jobRunner
	entry  *runningJob
}

func (p *jobProgress) SetTotal(total int64) {
	p.runner.mu.Lock()
	p.entry.job.Total = total
	p.runner.mu.Unlock()
}

func (p *jobProgress) Add(delta int64) {
	p.runner.mu.Lock()
	p.entry.job.Done += delta
	p.runner.mu.Unlock()
}

// Jobs liefert alle Aufträge, die neuesten zuerst.
func (f *Filesystem) Jobs() []Job {
	r := f.jobs
	r.mu.Lock()
	defer r.mu.Unlock()
	r.pruneLocked()
	list := make([]Job, 0, len(r.jobs))
	for _, entry := range r.jobs {
		list = append(list, entry.job)
	}
	slices.SortFunc(list, func(a, b Job) int {
		if c := b.StartedAt.Compare(a.StartedAt); c != 0 {
			return c
		}
		return strings.Compare(a.ID, b.ID)
	})
	return list
}

// CancelJob bricht einen laufenden Auftrag ab; beendete bleiben unverändert.
func (f *Filesystem) CancelJob(id string) error {
	r := f.jobs
	r.mu.Lock()
	defer r.mu.Unlock()
	entry, ok := r.jobs[id]
	if !ok {
		return ErrJobNotFound
	}
	entry.cancel()
	return nil
}

// StartCompress packt im Hintergrund.
func (f *Filesystem) StartCompress(dir string, names []string, format string) (Job, error) {
	if _, err := Clean(dir); err != nil {
		return Job{}, err
	}
	source := Display(mustClean(dir))
	return f.jobs.start(JobCompress, source, "", func(ctx context.Context, progress Progress) (JobResult, error) {
		result, err := f.Compress(ctx, dir, names, format, progress)
		return JobResult{Target: result.Path, Skipped: result.Skipped}, err
	})
}

// StartDecompress entpackt im Hintergrund.
func (f *Filesystem) StartDecompress(archive, dest string) (Job, error) {
	if _, err := Clean(archive); err != nil {
		return Job{}, err
	}
	if _, err := Clean(dest); err != nil {
		return Job{}, err
	}
	if _, ok := ArchiveFormat(archive); !ok {
		return Job{}, failure(ErrArchive, "Unbekanntes Archivformat; unterstützt werden zip, tar, tar.gz und tar.bz2.")
	}
	return f.jobs.start(JobDecompress, Display(mustClean(archive)), Display(mustClean(dest)),
		func(ctx context.Context, progress Progress) (JobResult, error) {
			result, err := f.Decompress(ctx, archive, dest, progress)
			return JobResult{Target: result.Path, Skipped: result.Skipped}, err
		})
}

// StartPull lädt im Hintergrund eine Datei aus dem Internet in einen Ordner.
func (f *Filesystem) StartPull(rawURL, dir, name string) (Job, error) {
	target, err := ParsePullURL(rawURL)
	if err != nil {
		return Job{}, err
	}
	if _, err := Clean(dir); err != nil {
		return Job{}, err
	}
	if name != "" && !ValidName(name) {
		return Job{}, ErrInvalidPath
	}
	return f.jobs.start(JobPull, target.Redacted(), Display(mustClean(dir)),
		func(ctx context.Context, progress Progress) (JobResult, error) {
			written, err := f.Pull(ctx, target, dir, name, progress)
			return JobResult{Target: written}, err
		})
}

func mustClean(raw string) string {
	relative, err := Clean(raw)
	if err != nil {
		return "."
	}
	return relative
}
