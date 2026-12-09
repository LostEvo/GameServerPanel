// Package version enthält die Version des Daemons und die Version der Panel-API.
package version

// Version wird beim Build gesetzt: -ldflags "-X github.com/lostevo/gameserverpanel/daemon/internal/version.Version=0.1.0".
var Version = "dev"

// String liefert die Version; ein leer gesetzter Wert (Build ohne Git) wird zu "dev".
func String() string {
	if Version == "" {
		return "dev"
	}
	return Version
}

// APIVersion ist die Version des Vertrags zwischen Panel und Daemon (DAEMON_API_VERSION in packages/shared).
// Sie steigt mit jeder Änderung, die ein älteres Panel oder einen älteren Daemon nicht mehr versteht;
// das Panel vergleicht sie und meldet einen veralteten Daemon.
//
//	1: Schritte 0–9
//	2: Backups, Wiederherstellung, Transfers, Absturzmeldungen (Phase 2)
//	3: GitHub-Repositories in der Server-Konfiguration ("git") und POST /api/remote/servers/{uuid}/git
//	4: Update des Daemons per Panel (GET/POST /api/update, GET /api/remote/daemon/files/{name})
//	5: Ordner im Repository für GitHub-Repositories ("source" in "git")
//	6: SFTP-Import (POST /api/servers/{uuid}/files/sftp-import), Import aus Pterodactyl-Volumes
const APIVersion = 6

// APIVersionHeader trägt APIVersion in jeder Antwort, damit das Panel auch bei unerwarteten Antworten
// erkennt, ob der Daemon zu alt ist.
const APIVersionHeader = "X-GSP-API-Version"
