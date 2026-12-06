// Package version enthält die Version des Daemons und die Version der Panel-API.
package version

// Version wird beim Build gesetzt: -ldflags "-X github.com/lostevo/gameserverpanel/daemon/internal/version.Version=0.1.0".
var Version = "dev"

// APIVersion ist die Version des Vertrags zwischen Panel und Daemon (DAEMON_API_VERSION in packages/shared).
const APIVersion = 1
