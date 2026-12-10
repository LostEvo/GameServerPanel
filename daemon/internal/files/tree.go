package files

import (
	"compress/gzip"
	"context"
	"fmt"
	"io"
	"io/fs"
	"os"
	"sort"
	"strings"
	"time"
)

// ExtractTarGz entpackt ein tar.gz aus einem Stream in den Ordner rawDest (nicht die Wurzel), mit denselben
// Schutzregeln wie Decompress. strip entfernt führende Pfadteile je Eintrag; ist subdir gesetzt, wird danach nur
// dieser Ordner des Archivs übernommen (ohne den Ordner selbst). Fehlt er im Archiv, bleibt das Ziel unverändert.
// Mit replace enthält der Ordner
// danach genau den Inhalt des Archivs: Was nicht darin vorkommt, wird gelöscht – außer gesperrten Pfaden
// (Denylist), die weder geschrieben noch gelöscht werden. Bei einem Fehler bleibt Fremdes stehen.
func (f *Filesystem) ExtractTarGz(ctx context.Context, reader io.Reader, rawDest string, strip int, subdir string, replace bool) (ArchiveResult, error) {
	return f.ExtractTarGzProgress(ctx, reader, rawDest, strip, subdir, replace, nil)
}

// ExtractTarGzProgress ist ExtractTarGz und meldet jede Datei im übernommenen Teil an progress (optional).
func (f *Filesystem) ExtractTarGzProgress(ctx context.Context, reader io.Reader, rawDest string, strip int, subdir string, replace bool, progress EntryProgress) (ArchiveResult, error) {
	dest, err := Clean(rawDest)
	if err != nil {
		return ArchiveResult{}, err
	}
	if dest == "." {
		return ArchiveResult{}, ErrRootChange
	}
	if f.Denied(dest) {
		return ArchiveResult{}, ErrDenied
	}
	root, err := f.openRoot()
	if err != nil {
		return ArchiveResult{}, err
	}
	defer root.Close()
	if err := f.mkdirAll(root, dest); err != nil {
		return ArchiveResult{}, err
	}
	gz, err := gzip.NewReader(contextReader{ctx: ctx, reader: reader})
	if err != nil {
		return ArchiveResult{}, ErrArchive
	}
	defer gz.Close()
	subdir = strings.Trim(strings.ReplaceAll(subdir, "\\", "/"), "/")
	x := &extractor{fs: f, root: root, dest: dest, limit: f.extractLimit(), modTimes: map[string]time.Time{}, strip: strip, subdir: subdir, entryProgress: progress}
	if replace {
		x.seen = map[string]bool{}
	}
	err = x.tar(ctx, gz)
	f.quota.Adjust(x.written)
	if err == nil && subdir != "" && x.matched == 0 {
		// Ohne diese Prüfung würde replace den ganzen Zielordner leeren.
		err = failure(ErrNotFound, fmt.Sprintf("Den Ordner %q gibt es im Repository nicht.", subdir))
	}
	if err == nil && replace {
		err = f.removeUnseen(root, dest, x.seen)
	}
	for dir, mtime := range x.modTimes {
		_ = root.Chtimes(dir, mtime, mtime)
	}
	if err != nil {
		return ArchiveResult{}, err
	}
	return ArchiveResult{Path: Display(dest), Skipped: x.skipped}, nil
}

// removeUnseen löscht unter dest alles, was nicht in seen steht; gesperrte Pfade bleiben.
func (f *Filesystem) removeUnseen(root *os.Root, dest string, seen map[string]bool) error {
	var remove []string
	walkErr := fs.WalkDir(root.FS(), dest, func(current string, entry fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if current == dest || seen[current] {
			return nil
		}
		if f.Denied(current) {
			if entry.IsDir() {
				return fs.SkipDir
			}
			return nil
		}
		remove = append(remove, current)
		if entry.IsDir() {
			return fs.SkipDir
		}
		return nil
	})
	if walkErr != nil {
		return mapError(walkErr)
	}
	sort.Strings(remove)
	for _, current := range remove {
		// Ein Ordner mit gesperrtem Inhalt bleibt, nur sein übriger Inhalt geht
		if f.hasDenylist() {
			if err := f.checkTree(root, current); err != nil {
				if err := f.removeUnseen(root, current, seen); err != nil {
					return err
				}
				continue
			}
		}
		if err := f.removeCounted(root, current); err != nil {
			return err
		}
	}
	return nil
}
