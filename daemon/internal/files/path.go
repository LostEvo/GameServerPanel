package files

import (
	"path"
	"strings"
	"unicode/utf8"
)

// MaxPathLength begrenzt Pfade, die Panel, Browser oder SFTP schicken.
const MaxPathLength = 4096

// maxNameLength entspricht NAME_MAX unter Linux.
const maxNameLength = 255

// Clean macht aus einem Pfad, wie ihn Nutzer sehen ("/config/server.cfg"), einen Pfad relativ zum
// Volume ("config/server.cfg"); die Wurzel ist ".". ".." kann das Volume nicht verlassen, Nullbytes und
// ungültiges UTF-8 werden abgelehnt.
func Clean(raw string) (string, error) {
	if len(raw) > MaxPathLength || strings.ContainsRune(raw, 0) || !utf8.ValidString(raw) {
		return "", ErrInvalidPath
	}
	cleaned := path.Clean("/" + strings.ReplaceAll(raw, "\\", "/"))
	if cleaned == "/" {
		return ".", nil
	}
	relative := cleaned[1:]
	for _, part := range strings.Split(relative, "/") {
		if len(part) > maxNameLength {
			return "", ErrInvalidPath
		}
	}
	return relative, nil
}

// Display ist die Schreibweise für Nutzer: "/" für die Wurzel, sonst mit führendem Schrägstrich.
func Display(relative string) string {
	if relative == "." || relative == "" {
		return "/"
	}
	return "/" + relative
}

// ValidName prüft einen einzelnen Datei- oder Ordnernamen (ohne Schrägstrich).
func ValidName(name string) bool {
	return name != "" && name != "." && name != ".." && len(name) <= maxNameLength &&
		!strings.ContainsAny(name, "/\\\x00") && utf8.ValidString(name)
}

// parent liefert den übergeordneten Ordner eines relativen Pfads ("." für die Wurzel).
func parent(relative string) string {
	return path.Dir(relative)
}

// within meldet, ob child gleich ancestor ist oder darunter liegt.
func within(child, ancestor string) bool {
	if ancestor == "." {
		return true
	}
	return child == ancestor || strings.HasPrefix(child, ancestor+"/")
}
