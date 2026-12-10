package server

import (
	"context"
	"io"
	"time"

	"github.com/lostevo/gameserverpanel/daemon/internal/gitsync"
)

// Mount bindet ein Verzeichnis der Node in den Container.
type Mount struct {
	Source   string
	Target   string
	ReadOnly bool
}

// ContainerSpec beschreibt einen Container unabhängig von der Docker-API.
type ContainerSpec struct {
	Name       string
	Image      string
	User       string
	Entrypoint []string
	Cmd        []string
	Env        []string
	Hostname   string
	Network    string
	Mounts     []Mount
	Ports      []Allocation
	Labels     map[string]string
	// MemoryBytes 0 = unbegrenzt; MemorySwapBytes ist Arbeitsspeicher plus Swap (-1 = Swap unbegrenzt).
	MemoryBytes     int64
	MemorySwapBytes int64
	NanoCPUs        int64
	CpusetCpus      string
	BlkioWeight     uint16
	OOMKillDisable  bool
	PidsLimit       int64
	ReadOnlyRootfs  bool
	Tmpfs           map[string]string
	// CapDrop sind die Capabilities, die dem Container entzogen werden.
	CapDrop []string
	// NoNewPrivileges verhindert, dass Prozesse im Container per setuid mehr Rechte bekommen.
	NoNewPrivileges bool
}

// ContainerState ist der Zustand eines vorhandenen Containers.
type ContainerState struct {
	Exists    bool
	Running   bool
	ExitCode  int
	OOMKilled bool
	// StartedAt ist der Startzeitpunkt eines laufenden Containers.
	StartedAt time.Time
}

// Attachment ist die Verbindung zu Ein- und Ausgabe eines Containers (TTY).
type Attachment interface {
	io.Reader
	io.Writer
	Close() error
}

// Runtime ist die Schnittstelle zur Container-Engine (Docker); in Tests durch eine Attrappe ersetzt.
type Runtime interface {
	// PullImage lädt ein Image. Scheitert das, ist ein bereits vorhandenes lokales Image ausreichend.
	PullImage(ctx context.Context, image string, progress func(string)) error
	// EnsureNetwork legt das Bridge-Netz an, falls nötig, und liefert die Gateway-Adresse.
	EnsureNetwork(ctx context.Context, name string) (string, error)
	// CreateContainer legt den Container an; ein alter Container gleichen Namens wird vorher entfernt.
	CreateContainer(ctx context.Context, spec ContainerSpec) error
	AttachContainer(ctx context.Context, name string) (Attachment, error)
	StartContainer(ctx context.Context, name string) error
	// WaitContainer blockiert, bis der Container nicht mehr läuft.
	WaitContainer(ctx context.Context, name string) (exitCode int, oomKilled bool, err error)
	SignalContainer(ctx context.Context, name, signal string) error
	// RemoveContainer entfernt den Container (auch laufend); fehlt er, ist das kein Fehler.
	RemoveContainer(ctx context.Context, name string) error
	InspectContainer(ctx context.Context, name string) (ContainerState, error)
	// StreamStats ruft fn etwa einmal pro Sekunde mit Messwerten auf, bis ctx endet oder der Container
	// nicht mehr läuft.
	StreamStats(ctx context.Context, name string, fn func(ContainerStats)) error
}

// Reporter meldet Ereignisse eines Servers an das Panel.
type Reporter interface {
	// ReportInstall meldet das Ergebnis einer Installation.
	ReportInstall(ctx context.Context, uuid string, successful, reinstall bool) error
	// ReportCrash meldet einen Absturz (für Aktivitätsprotokoll und Benachrichtigungen).
	ReportCrash(ctx context.Context, uuid string, crash Crash) error
	// ReportGit meldet das Ergebnis der GitHub-Abgleiche vor einem Start.
	ReportGit(ctx context.Context, uuid string, results []GitResult) error
}

// GitClient holt GitHub-Repositories (gitsync.Client; in Tests austauschbar).
type GitClient interface {
	Resolve(ctx context.Context, repo gitsync.Repo) (string, error)
	Download(ctx context.Context, repo gitsync.Repo, sha string) (io.ReadCloser, error)
	// TreeSize liefert den Umfang des Commits für die Fortschrittsanzeige; Fehler sind dafür unkritisch.
	TreeSize(ctx context.Context, repo gitsync.Repo, sha string) (gitsync.TreeSize, error)
}

// GitResult ist das Ergebnis eines Abgleichs (remoteGitSyncSchema in packages/shared).
type GitResult struct {
	ID string `json:"id"`
	// Commit ist der Stand im Ordner; leer, wenn noch nie erfolgreich geholt
	Commit string `json:"commit"`
	// Changed: Der Ordner wurde in diesem Abgleich aktualisiert
	Changed bool      `json:"changed"`
	Error   string    `json:"error"`
	At      time.Time `json:"at"`
}

// Crash beschreibt einen Absturz (remoteCrashSchema in packages/shared).
type Crash struct {
	ExitCode  int  `json:"exitCode"`
	OOMKilled bool `json:"oomKilled"`
	// Crashes zählt die Abstürze der letzten 10 Minuten, diesen eingeschlossen.
	Crashes int `json:"crashes"`
	// RestartIn ist die Wartezeit bis zum automatischen Neustart in Sekunden; 0 heißt kein Neustart.
	RestartIn int `json:"restartIn"`
	// At ist der Zeitpunkt des Absturzes.
	At time.Time `json:"at"`
}
