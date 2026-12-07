// Package files verwaltet die Dateien eines Game-Servers: sicher innerhalb seines Volumes, mit Denylist
// des Eggs und Speicherplatz-Grenze. Dateimanager im Panel und SFTP nutzen dieselben Operationen.
package files

import "net/http"

// Error ist ein Fehler, den API und SFTP mit Code und HTTP-Status weitergeben.
type Error struct {
	Code    string
	Status  int
	Message string
}

func (e *Error) Error() string { return e.Message }

var (
	ErrInvalidPath  = &Error{"invalid_path", http.StatusBadRequest, "Der Pfad ist ungültig."}
	ErrNotFound     = &Error{"file_not_found", http.StatusNotFound, "Datei oder Ordner existiert nicht."}
	ErrExists       = &Error{"file_exists", http.StatusConflict, "Am Ziel existiert bereits eine Datei oder ein Ordner."}
	ErrNotDirectory = &Error{"not_a_directory", http.StatusBadRequest, "Der Pfad ist kein Ordner."}
	ErrIsDirectory  = &Error{"is_a_directory", http.StatusBadRequest, "Der Pfad ist ein Ordner."}
	ErrNotRegular   = &Error{"not_a_file", http.StatusBadRequest, "Der Pfad ist keine normale Datei."}
	ErrDenied       = &Error{"file_denied", http.StatusForbidden, "Diese Datei ist für den Zugriff gesperrt."}
	ErrRootChange   = &Error{"root_protected", http.StatusBadRequest, "Das Hauptverzeichnis lässt sich nicht ändern."}
	ErrIntoItself   = &Error{"into_itself", http.StatusBadRequest, "Ein Ordner lässt sich nicht in sich selbst verschieben oder kopieren."}
	ErrTooLarge     = &Error{"file_too_large", http.StatusRequestEntityTooLarge, "Die Datei ist zu groß für den Editor."}
	ErrBinary       = &Error{"file_binary", http.StatusUnsupportedMediaType, "Die Datei ist keine Textdatei."}
	ErrDiskFull     = &Error{"disk_exceeded", http.StatusConflict, "Der Speicherplatz des Servers reicht nicht aus."}
	ErrArchive      = &Error{"invalid_archive", http.StatusUnprocessableEntity, "Das Archiv ist beschädigt oder hat ein unbekanntes Format."}
	ErrTooManyJobs  = &Error{"too_many_jobs", http.StatusTooManyRequests, "Es laufen bereits zu viele Dateiaufträge für diesen Server."}
	ErrJobNotFound  = &Error{"job_not_found", http.StatusNotFound, "Der Auftrag existiert nicht."}
	ErrInvalidMode  = &Error{"invalid_mode", http.StatusBadRequest, "Rechte müssen als Oktalzahl zwischen 000 und 777 angegeben werden."}
	ErrInvalidURL   = &Error{"invalid_url", http.StatusBadRequest, "Die Adresse ist ungültig oder nicht erlaubt."}
	ErrClosed       = &Error{"server_not_found", http.StatusNotFound, "Der Server existiert auf dieser Node nicht."}
)

// failure erzeugt einen Fehler mit eigenem Text zu einem bekannten Code.
func failure(base *Error, message string) *Error {
	return &Error{Code: base.Code, Status: base.Status, Message: message}
}
