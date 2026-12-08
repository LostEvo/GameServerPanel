package files

import (
	"archive/tar"
	"compress/gzip"
	"context"
	"errors"
	"io"
	"io/fs"
	"os"
	"syscall"
	"time"
)

// WriteBackup packt das ganze Volume als tar.gz nach out. ignore folgt der Schreibweise von .gitignore
// (wie die Denylist); getroffene Ordner werden samt Inhalt übersprungen. Die Denylist des Eggs gilt hier
// nicht: Ein Backup enthält alle Dateien. Symlinks werden als Links gespeichert, Sonderdateien übergangen.
// Geliefert wird die Zahl der übergangenen Einträge.
func (f *Filesystem) WriteBackup(ctx context.Context, out io.Writer, ignore []string, progress Progress) (int, error) {
	if progress == nil {
		progress = noProgress{}
	}
	root, err := f.openRoot()
	if err != nil {
		return 0, err
	}
	defer root.Close()
	ignored := NewDenylist(ignore)
	compressor, err := gzip.NewWriterLevel(out, gzip.DefaultCompression)
	if err != nil {
		return 0, err
	}
	writer := tar.NewWriter(compressor)
	skipped := 0
	err = fs.WalkDir(root.FS(), ".", func(current string, entry fs.DirEntry, err error) error {
		if err != nil {
			return mapError(err)
		}
		if ctx.Err() != nil {
			return ctx.Err()
		}
		if current == "." {
			return nil
		}
		if ignored.Denied(current) {
			if entry.IsDir() {
				return fs.SkipDir
			}
			return nil
		}
		info, err := entry.Info()
		if err != nil {
			if errors.Is(err, fs.ErrNotExist) {
				// Während des Packens gelöscht
				return nil
			}
			return mapError(err)
		}
		link := ""
		switch {
		case info.Mode()&fs.ModeSymlink != 0:
			target, err := root.Readlink(current)
			if err != nil {
				return mapError(err)
			}
			link = target
		case !info.IsDir() && !info.Mode().IsRegular():
			skipped++
			return nil
		}
		header, err := tar.FileInfoHeader(info, link)
		if err != nil {
			return err
		}
		header.Name = current
		if info.IsDir() {
			header.Name += "/"
		}
		header.Uid, header.Gid, header.Uname, header.Gname = 0, 0, "", ""
		header.Format = tar.FormatPAX
		if !info.Mode().IsRegular() {
			return writer.WriteHeader(header)
		}
		return writeBackupFile(ctx, root, current, header, writer, progress)
	})
	if closeErr := writer.Close(); err == nil {
		err = closeErr
	}
	if closeErr := compressor.Close(); err == nil {
		err = closeErr
	}
	return skipped, err
}

// writeBackupFile schreibt eine Datei ins Archiv. Wächst sie während des Packens (z. B. ein Log), wird
// nur die Länge aus dem Kopf übernommen; schrumpft sie, wird mit Nullen aufgefüllt, damit das Archiv
// gültig bleibt.
func writeBackupFile(ctx context.Context, root *os.Root, relative string, header *tar.Header, writer *tar.Writer, progress Progress) error {
	source, err := root.OpenFile(relative, os.O_RDONLY|syscall.O_NOFOLLOW, 0)
	if err != nil {
		if errors.Is(err, fs.ErrNotExist) {
			return nil
		}
		return mapError(err)
	}
	defer source.Close()
	if err := writer.WriteHeader(header); err != nil {
		return err
	}
	reader := &progressReader{reader: contextReader{ctx: ctx, reader: io.LimitReader(source, header.Size)}, progress: progress}
	written, err := io.Copy(writer, reader)
	if err != nil {
		return err
	}
	if written < header.Size {
		_, err = io.CopyN(writer, zeroReader{}, header.Size-written)
	}
	return err
}

type zeroReader struct{}

func (zeroReader) Read(p []byte) (int, error) {
	clear(p)
	return len(p), nil
}

// RestoreBackup spielt ein tar.gz aus WriteBackup in das Volume zurück. Mit truncate wird vorher alles
// gelöscht, sonst werden vorhandene Dateien überschrieben und andere bleiben. Für Pfade gelten dieselben
// Schutzregeln wie beim Entpacken, nur die Denylist des Eggs nicht. Symlinks werden übergangen.
func (f *Filesystem) RestoreBackup(ctx context.Context, archive io.Reader, truncate bool, progress Progress) (ArchiveResult, error) {
	if progress == nil {
		progress = noProgress{}
	}
	root, err := f.openRoot()
	if err != nil {
		return ArchiveResult{}, err
	}
	defer root.Close()
	if truncate {
		if err := f.truncateRoot(root); err != nil {
			return ArchiveResult{}, err
		}
	}
	gz, err := gzip.NewReader(&progressReader{reader: contextReader{ctx: ctx, reader: archive}, progress: progress})
	if err != nil {
		if ctxErr := ctx.Err(); ctxErr != nil {
			return ArchiveResult{}, ctxErr
		}
		return ArchiveResult{}, ErrArchive
	}
	defer gz.Close()
	x := &extractor{fs: f, root: root, dest: ".", limit: f.extractLimit(), modTimes: map[string]time.Time{}, system: true}
	err = x.tar(ctx, gz)
	f.quota.Adjust(x.written)
	for dir, mtime := range x.modTimes {
		_ = root.Chtimes(dir, mtime, mtime)
	}
	if err != nil {
		return ArchiveResult{}, err
	}
	return ArchiveResult{Path: "/", Skipped: x.skipped}, nil
}

// truncateRoot löscht alle Einträge im Volume und zieht ihre Größe von der Belegung ab.
func (f *Filesystem) truncateRoot(root *os.Root) error {
	entries, err := fs.ReadDir(root.FS(), ".")
	if err != nil {
		return mapError(err)
	}
	var freed int64
	for _, entry := range entries {
		size, _ := treeSize(root, entry.Name())
		if err := root.RemoveAll(entry.Name()); err != nil {
			return mapError(err)
		}
		freed += size
	}
	f.quota.Adjust(-freed)
	return nil
}

// treeSize summiert die Größe regulärer Dateien unter relative.
func treeSize(root *os.Root, relative string) (int64, error) {
	var total int64
	err := fs.WalkDir(root.FS(), relative, func(_ string, entry fs.DirEntry, err error) error {
		if err != nil {
			return nil
		}
		if entry.Type().IsRegular() {
			if info, err := entry.Info(); err == nil {
				total += info.Size()
			}
		}
		return nil
	})
	return total, err
}
