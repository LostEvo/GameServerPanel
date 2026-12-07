package files

import (
	"path"
	"strings"
)

// Denylist sperrt Dateien nach den Mustern des Eggs (fileDenylist). Die Schreibweise folgt .gitignore:
//
//   - "*.jar" ohne Schrägstrich trifft den Namen in jeder Tiefe;
//   - "config/secret.cfg" oder "/config/*.cfg" mit Schrägstrich gelten ab dem Hauptverzeichnis;
//   - ein Treffer auf einen Ordner sperrt alles darunter;
//   - "!muster" hebt eine frühere Sperre wieder auf; das letzte passende Muster entscheidet.
type Denylist struct {
	rules []denyRule
}

type denyRule struct {
	pattern  string
	anchored bool
	negate   bool
}

// NewDenylist übernimmt die Muster; leere oder ungültige Muster werden übergangen.
func NewDenylist(patterns []string) Denylist {
	rules := make([]denyRule, 0, len(patterns))
	for _, raw := range patterns {
		pattern := strings.TrimSpace(raw)
		negate := strings.HasPrefix(pattern, "!")
		pattern = strings.TrimPrefix(pattern, "!")
		pattern = strings.TrimSuffix(pattern, "/")
		anchored := strings.Contains(pattern, "/")
		pattern = strings.TrimPrefix(pattern, "/")
		if pattern == "" {
			continue
		}
		if _, err := path.Match(pattern, ""); err != nil {
			continue
		}
		rules = append(rules, denyRule{pattern: pattern, anchored: anchored, negate: negate})
	}
	return Denylist{rules: rules}
}

// Empty meldet, ob keine Muster gelten.
func (d Denylist) Empty() bool { return len(d.rules) == 0 }

// Denied meldet, ob der relative Pfad selbst oder einer seiner Ordner gesperrt ist.
func (d Denylist) Denied(relative string) bool {
	if len(d.rules) == 0 || relative == "." {
		return false
	}
	parts := strings.Split(relative, "/")
	// Von außen nach innen: eine Sperre des Ordners gilt für alles darunter, solange kein späteres
	// Muster den tieferen Pfad ausdrücklich freigibt.
	denied := false
	for depth := 1; depth <= len(parts); depth++ {
		prefix := strings.Join(parts[:depth], "/")
		name := parts[depth-1]
		for _, rule := range d.rules {
			subject := name
			if rule.anchored {
				subject = prefix
			}
			if matched, _ := path.Match(rule.pattern, subject); matched {
				denied = !rule.negate
			}
		}
	}
	return denied
}
