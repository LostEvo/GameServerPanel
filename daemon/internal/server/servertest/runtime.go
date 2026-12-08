// Package servertest enthält eine Container-Attrappe für Tests von server und api.
package servertest

import (
	"bufio"
	"context"
	"errors"
	"fmt"
	"io"
	"strings"
	"sync"
	"time"

	"github.com/lostevo/gameserverpanel/daemon/internal/server"
)

// Program simuliert den Hauptprozess eines Containers: es liest Eingaben von stdin, schreibt auf stdout
// und liefert den Exit-Code.
type Program func(c *Container, stdin *bufio.Scanner, stdout io.Writer) int

// GameProgram verhält sich wie ein einfacher Game-Server: meldet "Done" und endet bei "stop" (Exit 0)
// oder "crash" (Exit 1); andere Eingaben werden zurückgegeben.
func GameProgram(_ *Container, stdin *bufio.Scanner, stdout io.Writer) int {
	fmt.Fprint(stdout, "Starte Server\r\n")
	fmt.Fprint(stdout, "Done (1.2s)! For help, type \"help\"\r\n")
	for stdin.Scan() {
		switch line := stdin.Text(); line {
		case "stop":
			fmt.Fprint(stdout, "Stopping server\r\n")
			return 0
		case "crash":
			return 1
		default:
			fmt.Fprintf(stdout, "> %s\r\n", line)
		}
	}
	return 0
}

// InstallProgram simuliert ein erfolgreiches Install-Skript.
func InstallProgram(_ *Container, _ *bufio.Scanner, stdout io.Writer) int {
	fmt.Fprint(stdout, "Lade Dateien\n")
	fmt.Fprint(stdout, "Installation fertig\n")
	return 0
}

// Container ist ein simulierter Container.
type Container struct {
	Spec server.ContainerSpec

	mu        sync.Mutex
	running   bool
	exited    chan struct{}
	exitCode  int
	oomKilled bool
	startedAt time.Time
	stdinR    *io.PipeReader
	stdinW    *io.PipeWriter
	stdoutR   *io.PipeReader
	stdoutW   *io.PipeWriter
}

// Exit beendet den Container von außen (z. B. Signal oder OOM).
func (c *Container) Exit(code int, oomKilled bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if !c.running {
		return
	}
	c.running = false
	c.exitCode = code
	c.oomKilled = oomKilled
	_ = c.stdinR.CloseWithError(io.EOF)
	_ = c.stdoutW.Close()
	close(c.exited)
}

// Runtime ist eine server.Runtime im Speicher.
type Runtime struct {
	mu         sync.Mutex
	containers map[string]*Container
	images     map[string]bool
	// Programs bestimmt das Verhalten je Rolle ("server", "installer").
	Programs map[string]Program
	// FailPull lässt PullImage für fehlende Images scheitern.
	FailPull bool
	Signals  []string
	Gateway  string
	// Stats liefert die Messwerte, die StreamStats für laufende Container meldet (Standard: feste Werte).
	Stats func(name string, tick int) server.ContainerStats
	// StatsInterval ist der Abstand der Messwerte (Standard 10 ms).
	StatsInterval time.Duration
}

// NewRuntime erzeugt die Attrappe mit GameProgram und InstallProgram.
func NewRuntime() *Runtime {
	return &Runtime{
		containers: map[string]*Container{},
		images:     map[string]bool{},
		Programs:   map[string]Program{"server": GameProgram, "installer": InstallProgram},
		Gateway:    "172.18.0.1",
	}
}

// AddImage legt ein lokal vorhandenes Image an.
func (r *Runtime) AddImage(image string) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.images[image] = true
}

// Container liefert einen Container nach Namen.
func (r *Runtime) Container(name string) *Container {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.containers[name]
}

// SignalLog liefert die gesendeten Signale ("name:SIGNAL").
func (r *Runtime) SignalLog() []string {
	r.mu.Lock()
	defer r.mu.Unlock()
	return append([]string(nil), r.Signals...)
}

func (r *Runtime) PullImage(_ context.Context, image string, progress func(string)) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.FailPull {
		if r.images[image] {
			progress("Registry nicht erreichbar, verwende lokale Kopie.")
			return nil
		}
		return errors.New("pull access denied")
	}
	r.images[image] = true
	progress("Status: Image is up to date for " + image)
	return nil
}

func (r *Runtime) EnsureNetwork(context.Context, string) (string, error) { return r.Gateway, nil }

func (r *Runtime) CreateContainer(_ context.Context, spec server.ContainerSpec) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	if old, ok := r.containers[spec.Name]; ok {
		old.Exit(137, false)
	}
	if !r.images[spec.Image] {
		return fmt.Errorf("No such image: %s", spec.Image)
	}
	container := &Container{Spec: spec, exited: make(chan struct{})}
	container.stdinR, container.stdinW = io.Pipe()
	container.stdoutR, container.stdoutW = io.Pipe()
	close(container.exited)
	r.containers[spec.Name] = container
	return nil
}

func (r *Runtime) lookup(name string) (*Container, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	container, ok := r.containers[name]
	if !ok {
		return nil, fmt.Errorf("No such container: %s", name)
	}
	return container, nil
}

type attachment struct {
	container *Container
}

func (a attachment) Read(p []byte) (int, error)  { return a.container.stdoutR.Read(p) }
func (a attachment) Write(p []byte) (int, error) { return a.container.stdinW.Write(p) }
func (a attachment) Close() error                { return nil }

func (r *Runtime) AttachContainer(_ context.Context, name string) (server.Attachment, error) {
	container, err := r.lookup(name)
	if err != nil {
		return nil, err
	}
	return attachment{container: container}, nil
}

func (r *Runtime) StartContainer(_ context.Context, name string) error {
	container, err := r.lookup(name)
	if err != nil {
		return err
	}
	program := r.Programs[container.Spec.Labels["gsp.role"]]
	if program == nil {
		return errors.New("kein Programm für " + name)
	}
	container.mu.Lock()
	if container.running {
		container.mu.Unlock()
		return errors.New("läuft bereits")
	}
	container.running = true
	container.startedAt = time.Now()
	container.exited = make(chan struct{})
	container.mu.Unlock()
	go func() {
		scanner := bufio.NewScanner(container.stdinR)
		code := program(container, scanner, container.stdoutW)
		container.Exit(code, false)
	}()
	return nil
}

func (r *Runtime) WaitContainer(ctx context.Context, name string) (int, bool, error) {
	container, err := r.lookup(name)
	if err != nil {
		return -1, false, err
	}
	container.mu.Lock()
	exited := container.exited
	container.mu.Unlock()
	select {
	case <-exited:
	case <-ctx.Done():
		return -1, false, ctx.Err()
	}
	container.mu.Lock()
	defer container.mu.Unlock()
	return container.exitCode, container.oomKilled, nil
}

var signalCodes = map[string]int{"SIGINT": 130, "SIGTERM": 143, "SIGKILL": 137}

func (r *Runtime) SignalContainer(_ context.Context, name, signal string) error {
	r.mu.Lock()
	r.Signals = append(r.Signals, name+":"+signal)
	container := r.containers[name]
	r.mu.Unlock()
	if container == nil {
		return nil
	}
	if code, ok := signalCodes[strings.ToUpper(signal)]; ok {
		container.Exit(code, false)
	}
	return nil
}

func (r *Runtime) RemoveContainer(_ context.Context, name string) error {
	r.mu.Lock()
	container := r.containers[name]
	delete(r.containers, name)
	r.mu.Unlock()
	if container != nil {
		container.Exit(137, false)
	}
	return nil
}

func (r *Runtime) InspectContainer(_ context.Context, name string) (server.ContainerState, error) {
	container, err := r.lookup(name)
	if err != nil {
		return server.ContainerState{}, nil
	}
	container.mu.Lock()
	defer container.mu.Unlock()
	state := server.ContainerState{Exists: true, Running: container.running, ExitCode: container.exitCode, OOMKilled: container.oomKilled}
	if container.running {
		state.StartedAt = container.startedAt
	}
	return state, nil
}

// StreamStats meldet in festen Abständen Messwerte, solange der Container läuft.
func (r *Runtime) StreamStats(ctx context.Context, name string, fn func(server.ContainerStats)) error {
	container, err := r.lookup(name)
	if err != nil {
		return err
	}
	r.mu.Lock()
	interval, source := r.StatsInterval, r.Stats
	r.mu.Unlock()
	if interval <= 0 {
		interval = 10 * time.Millisecond
	}
	if source == nil {
		source = func(_ string, tick int) server.ContainerStats {
			return server.ContainerStats{CPU: 50, Memory: 256 << 20, MemoryLimit: 1 << 30, NetRx: uint64(tick) * 1000, NetTx: uint64(tick) * 500}
		}
	}
	container.mu.Lock()
	exited := container.exited
	container.mu.Unlock()
	ticker := time.NewTicker(interval)
	defer ticker.Stop()
	for tick := 1; ; tick++ {
		select {
		case <-ctx.Done():
			return nil
		case <-exited:
			return nil
		case <-ticker.C:
			fn(source(name, tick))
		}
	}
}

// Reporter zeichnet gemeldete Install-Ergebnisse auf.
type Reporter struct {
	mu      sync.Mutex
	Reports []string
	Done    chan string
	Crashes chan server.Crash
	Git     chan []server.GitResult
}

// NewReporter erzeugt einen Reporter, dessen Done-Kanal jede Meldung liefert.
func NewReporter() *Reporter {
	return &Reporter{Done: make(chan string, 16), Crashes: make(chan server.Crash, 16), Git: make(chan []server.GitResult, 16)}
}

func (r *Reporter) ReportInstall(_ context.Context, uuid string, successful, reinstall bool) error {
	report := fmt.Sprintf("%s successful=%t reinstall=%t", uuid, successful, reinstall)
	r.mu.Lock()
	r.Reports = append(r.Reports, report)
	r.mu.Unlock()
	r.Done <- report
	return nil
}

func (r *Reporter) ReportGit(_ context.Context, _ string, results []server.GitResult) error {
	select {
	case r.Git <- results:
	default:
	}
	return nil
}

func (r *Reporter) ReportCrash(_ context.Context, _ string, crash server.Crash) error {
	select {
	case r.Crashes <- crash:
	default:
	}
	return nil
}
