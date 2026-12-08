package server

import "net/http"

// Error ist ein Fehler, den die API mit Code und HTTP-Status an das Panel weitergibt.
type Error struct {
	Code    string
	Status  int
	Message string
}

func (e *Error) Error() string { return e.Message }

var (
	ErrNotFound      = &Error{"server_not_found", http.StatusNotFound, "Der Server existiert auf dieser Node nicht."}
	ErrInstalling    = &Error{"server_installing", http.StatusConflict, "Der Server wird gerade installiert."}
	ErrSuspended     = &Error{"server_suspended", http.StatusConflict, "Der Server ist gesperrt."}
	ErrNotRunning    = &Error{"server_not_running", http.StatusConflict, "Der Server läuft nicht."}
	ErrRunning       = &Error{"server_running", http.StatusConflict, "Der Server läuft bereits."}
	ErrDiskExceeded  = &Error{"disk_exceeded", http.StatusConflict, "Der Speicherplatz des Servers ist voll."}
	ErrDockerFailure = &Error{"docker_unavailable", http.StatusServiceUnavailable, "Docker ist nicht erreichbar."}
	ErrImporting     = &Error{"server_importing", http.StatusConflict, "Die Dateien des Servers werden gerade übernommen."}
	ErrFileJobs      = &Error{"file_jobs_running", http.StatusConflict, "Für den Server laufen noch Datei-Aufträge."}
	ErrRestoring     = &Error{"server_restoring", http.StatusConflict, "Ein Backup wird gerade wiederhergestellt."}
	ErrTransferring  = &Error{"server_transferring", http.StatusConflict, "Der Server wird gerade auf eine andere Node übertragen."}
)
