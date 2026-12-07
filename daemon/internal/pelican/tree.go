package pelican

import (
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"syscall"
	"time"
)

// ownerOf liefert Besitzer und Gruppe einer Datei (Linux).
func ownerOf(info fs.FileInfo) (int, int) {
	if stat, ok := info.Sys().(*syscall.Stat_t); ok {
		return int(stat.Uid), int(stat.Gid)
	}
	return 0, 0
}

// treeSize summiert die Größe aller regulären Dateien.
func treeSize(root string) (int64, error) {
	var total int64
	err := filepath.WalkDir(root, func(_ string, entry fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if entry.Type().IsRegular() {
			info, err := entry.Info()
			if err != nil {
				return err
			}
			total += info.Size()
		}
		return nil
	})
	return total, err
}

type dirTimes struct {
	path    string
	mode    fs.FileMode
	modTime time.Time
}

// copyTree kopiert root nach target (das noch nicht existieren darf). Ordner, Dateien und Symlinks
// behalten Rechte und Änderungszeit; Symlinks werden als Links kopiert, nicht verfolgt. Geräte, Pipes
// und Sockets werden übersprungen. Die Besitzrechte setzt der Aufrufer danach.
func copyTree(root, target string, progress func(int64)) error {
	var dirs []dirTimes
	err := filepath.WalkDir(root, func(path string, entry fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		rel, err := filepath.Rel(root, path)
		if err != nil {
			return err
		}
		dest := filepath.Join(target, rel)
		info, err := entry.Info()
		if err != nil {
			return err
		}
		mode := info.Mode()
		switch {
		case mode.IsDir():
			// Erst beschreibbar anlegen, die echten Rechte folgen nach dem Inhalt
			if err := os.Mkdir(dest, 0o700); err != nil {
				return err
			}
			dirs = append(dirs, dirTimes{path: dest, mode: mode.Perm(), modTime: info.ModTime()})
		case mode.IsRegular():
			if err := copyFile(path, dest, mode.Perm(), progress); err != nil {
				return err
			}
			if err := os.Chtimes(dest, info.ModTime(), info.ModTime()); err != nil {
				return err
			}
		case mode&fs.ModeSymlink != 0:
			link, err := os.Readlink(path)
			if err != nil {
				return err
			}
			if err := os.Symlink(link, dest); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		return err
	}
	// Innerste Ordner zuerst, damit Zeitstempel der Eltern nicht durch spätere Änderungen verfallen
	for _, dir := range slices.Backward(dirs) {
		if err := os.Chmod(dir.path, dir.mode); err != nil {
			return err
		}
		if err := os.Chtimes(dir.path, dir.modTime, dir.modTime); err != nil {
			return err
		}
	}
	return nil
}

func copyFile(source, dest string, perm fs.FileMode, progress func(int64)) error {
	in, err := os.Open(source)
	if err != nil {
		return err
	}
	defer in.Close()
	out, err := os.OpenFile(dest, os.O_WRONLY|os.O_CREATE|os.O_EXCL, perm)
	if err != nil {
		return err
	}
	_, copyErr := io.Copy(out, &countingReader{reader: in, progress: progress})
	closeErr := out.Close()
	if copyErr != nil {
		return fmt.Errorf("%s: %w", source, copyErr)
	}
	if closeErr != nil {
		return closeErr
	}
	// OpenFile wendet die umask an; die Rechte des Originals gelten exakt
	return os.Chmod(dest, perm)
}

type countingReader struct {
	reader   io.Reader
	progress func(int64)
}

func (c *countingReader) Read(p []byte) (int, error) {
	n, err := c.reader.Read(p)
	if n > 0 {
		c.progress(int64(n))
	}
	return n, err
}

// chownTree gibt alle Einträge unter root uid/gid; Symlinks selbst, nicht ihr Ziel.
func chownTree(root string, uid, gid int) error {
	return filepath.WalkDir(root, func(path string, _ fs.DirEntry, err error) error {
		if err != nil {
			if errors.Is(err, fs.ErrNotExist) {
				return nil
			}
			return err
		}
		return os.Lchown(path, uid, gid)
	})
}
