package files

import (
	"io/fs"
	"os"
	"sync"
	"syscall"
)

// Handle ist eine geöffnete Datei, deren Wachstum auf den Speicherplatz angerechnet wird (SFTP).
type Handle struct {
	fs   *Filesystem
	file *os.File

	mu   sync.Mutex
	size int64
}

// OpenFile öffnet eine normale Datei im Volume. Neue Dateien gehören dem Container-Nutzer; O_TRUNC gibt
// den bisherigen Platz frei.
func (f *Filesystem) OpenFile(raw string, flag int, perm fs.FileMode) (*Handle, error) {
	relative, err := Clean(raw)
	if err != nil {
		return nil, err
	}
	if relative == "." {
		return nil, ErrIsDirectory
	}
	if f.Denied(relative) {
		return nil, ErrDenied
	}
	root, err := f.openRoot()
	if err != nil {
		return nil, err
	}
	defer root.Close()
	var previous int64
	existed := false
	if info, err := root.Stat(relative); err == nil {
		if info.IsDir() {
			return nil, ErrIsDirectory
		}
		if !info.Mode().IsRegular() {
			return nil, ErrNotRegular
		}
		existed = true
		previous = info.Size()
	}
	file, err := root.OpenFile(relative, flag|syscall.O_NONBLOCK, perm&fs.ModePerm)
	if err != nil {
		return nil, mapError(err)
	}
	info, err := file.Stat()
	if err != nil || !info.Mode().IsRegular() {
		file.Close()
		if err != nil {
			return nil, mapError(err)
		}
		return nil, ErrNotRegular
	}
	if !existed && flag&os.O_CREATE != 0 {
		if err := root.Lchown(relative, f.uid, f.gid); err != nil {
			file.Close()
			return nil, mapError(err)
		}
	}
	if existed && flag&os.O_TRUNC != 0 && previous > 0 {
		f.quota.Adjust(-previous)
	}
	return &Handle{fs: f, file: file, size: info.Size()}, nil
}

// ReadAt liest ab einer Position.
func (h *Handle) ReadAt(p []byte, offset int64) (int, error) {
	return h.file.ReadAt(p, offset)
}

// WriteAt schreibt ab einer Position; was die Datei vergrößert, muss in den freien Platz passen.
func (h *Handle) WriteAt(p []byte, offset int64) (int, error) {
	h.mu.Lock()
	defer h.mu.Unlock()
	growth := offset + int64(len(p)) - h.size
	if growth > 0 {
		if available := h.fs.quota.Available(); available >= 0 && growth > available {
			return 0, ErrDiskFull
		}
	}
	n, err := h.file.WriteAt(p, offset)
	if end := offset + int64(n); end > h.size {
		h.fs.quota.Adjust(end - h.size)
		h.size = end
	}
	return n, mapError(err)
}

// Truncate ändert die Länge der Datei.
func (h *Handle) Truncate(size int64) error {
	h.mu.Lock()
	defer h.mu.Unlock()
	if growth := size - h.size; growth > 0 {
		if available := h.fs.quota.Available(); available >= 0 && growth > available {
			return ErrDiskFull
		}
	}
	if err := h.file.Truncate(size); err != nil {
		return mapError(err)
	}
	h.fs.quota.Adjust(size - h.size)
	h.size = size
	return nil
}

// Stat liefert die Angaben der geöffneten Datei.
func (h *Handle) Stat() (fs.FileInfo, error) {
	return h.file.Stat()
}

// Close schließt die Datei.
func (h *Handle) Close() error {
	return h.file.Close()
}
