//go:build unix

package files

import (
	"errors"
	"io"
	"io/fs"
	"os"
	"path"
	"syscall"

	"golang.org/x/sys/unix"
)

// Place verschiebt eine fertig hochgeladene Datei (außerhalb des Volumes) an ihr Ziel. Eine bestehende
// Datei wird ersetzt. Das Umbenennen läuft relativ zum geöffneten Zielordner (renameat), damit
// Symlinks im Pfad nicht aus dem Volume führen können; liegen Upload und Volume auf verschiedenen
// Dateisystemen, wird kopiert.
func (f *Filesystem) Place(temp, raw string) (Entry, error) {
	relative, err := Clean(raw)
	if err != nil {
		return Entry{}, err
	}
	if relative == "." {
		return Entry{}, ErrIsDirectory
	}
	if f.Denied(relative) {
		return Entry{}, ErrDenied
	}
	tempInfo, err := os.Lstat(temp)
	if err != nil || !tempInfo.Mode().IsRegular() {
		return Entry{}, ErrNotFound
	}
	root, err := f.openRoot()
	if err != nil {
		return Entry{}, err
	}
	defer root.Close()
	var previous int64
	if info, err := root.Lstat(relative); err == nil {
		if info.IsDir() {
			return Entry{}, ErrIsDirectory
		}
		if !info.Mode().IsRegular() {
			return Entry{}, ErrNotRegular
		}
		previous = info.Size()
	} else if !errors.Is(err, fs.ErrNotExist) {
		return Entry{}, mapError(err)
	}
	if limit := f.writeLimit(previous); limit >= 0 && tempInfo.Size() > limit {
		return Entry{}, ErrDiskFull
	}
	if err := f.mkdirAll(root, parent(relative)); err != nil {
		return Entry{}, err
	}
	if err := os.Chmod(temp, 0o644); err != nil {
		return Entry{}, err
	}
	if err := os.Lchown(temp, f.uid, f.gid); err != nil {
		return Entry{}, err
	}
	dir, err := root.Open(parent(relative))
	if err != nil {
		return Entry{}, mapError(err)
	}
	renameErr := unix.Renameat(unix.AT_FDCWD, temp, int(dir.Fd()), path.Base(relative))
	dir.Close()
	if errors.Is(renameErr, syscall.EXDEV) {
		renameErr = f.copyInto(root, temp, relative)
	}
	if renameErr != nil {
		return Entry{}, mapError(renameErr)
	}
	f.quota.Adjust(tempInfo.Size() - previous)
	info, err := root.Lstat(relative)
	if err != nil {
		return Entry{}, mapError(err)
	}
	return f.entry(root, relative, info), nil
}

func (f *Filesystem) copyInto(root *os.Root, temp, relative string) error {
	source, err := os.Open(temp)
	if err != nil {
		return err
	}
	defer source.Close()
	target, err := root.OpenFile(relative, os.O_WRONLY|os.O_CREATE|os.O_TRUNC|syscall.O_NOFOLLOW, 0o644)
	if err != nil {
		return err
	}
	_, copyErr := io.Copy(target, source)
	if closeErr := target.Close(); copyErr == nil {
		copyErr = closeErr
	}
	if copyErr == nil {
		copyErr = root.Lchown(relative, f.uid, f.gid)
	}
	if copyErr != nil {
		return copyErr
	}
	return os.Remove(temp)
}
