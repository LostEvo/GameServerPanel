package sftpd

import (
	"errors"
	"io"
	"io/fs"
	"os"
	"sync"
	"time"

	"github.com/pkg/sftp"

	"github.com/lostevo/gameserverpanel/daemon/internal/files"
	"github.com/lostevo/gameserverpanel/daemon/internal/panel"
	"github.com/lostevo/gameserverpanel/daemon/internal/server"
)

// handler bedient die SFTP-Anfragen einer Sitzung.
type handler struct {
	server      *server.Server
	user        string
	ip          string
	permissions map[string]bool
	activity    ActivitySink
}

var (
	errPermission  = sftp.ErrSSHFxPermissionDenied
	errUnsupported = sftp.ErrSSHFxOpUnsupported
)

// translate macht aus Fehlern des Dateisystems Fehler, die SFTP-Programme verstehen.
func translate(err error) error {
	if err == nil {
		return nil
	}
	var fileErr *files.Error
	if errors.As(err, &fileErr) {
		switch fileErr.Code {
		case files.ErrNotFound.Code:
			return os.ErrNotExist
		case files.ErrDenied.Code, files.ErrInvalidPath.Code, files.ErrRootChange.Code:
			return errPermission
		}
		return errors.New(fileErr.Message)
	}
	var serverErr *server.Error
	if errors.As(err, &serverErr) {
		return errors.New(serverErr.Message)
	}
	if errors.Is(err, fs.ErrNotExist) {
		return os.ErrNotExist
	}
	return sftp.ErrSSHFxFailure
}

// allowed prüft Recht und Zustand des Servers: gesperrt gar nicht, während der Installation nur lesend.
func (h *handler) allowed(permission string, write bool) error {
	if !h.permissions[permission] {
		return errPermission
	}
	snapshot := h.server.Snapshot()
	if snapshot.Suspended {
		return errors.New(server.ErrSuspended.Message)
	}
	if snapshot.Restoring {
		return errors.New(server.ErrRestoring.Message)
	}
	if snapshot.Transferring {
		return errors.New(server.ErrTransferring.Message)
	}
	if write && snapshot.Installing {
		return errors.New(server.ErrInstalling.Message)
	}
	return nil
}

func (h *handler) record(event string, properties map[string]string) {
	if h.activity == nil {
		return
	}
	h.activity.Add(panel.Activity{
		Event: event, Server: h.server.UUID(), User: h.user, IP: h.ip, At: time.Now().UTC(), Properties: properties,
	})
}

// Fileread öffnet eine Datei zum Herunterladen.
func (h *handler) Fileread(request *sftp.Request) (io.ReaderAt, error) {
	if err := h.allowed("file.read-content", false); err != nil {
		return nil, err
	}
	file, _, err := h.server.Files().Open(request.Filepath)
	if err != nil {
		return nil, translate(err)
	}
	return file, nil
}

// Filewrite öffnet eine Datei zum Hochladen.
func (h *handler) Filewrite(request *sftp.Request) (io.WriterAt, error) {
	return h.open(request)
}

// OpenFile öffnet eine Datei zum Lesen und Schreiben.
func (h *handler) OpenFile(request *sftp.Request) (sftp.WriterAtReaderAt, error) {
	return h.open(request)
}

func (h *handler) open(request *sftp.Request) (*writeHandle, error) {
	filesystem := h.server.Files()
	permission := "file.create"
	if _, err := filesystem.Info(request.Filepath, true); err == nil {
		permission = "file.update"
	}
	if err := h.allowed(permission, true); err != nil {
		return nil, err
	}
	pflags := request.Pflags()
	flag := os.O_WRONLY
	if pflags.Read {
		flag = os.O_RDWR
	}
	if pflags.Creat {
		flag |= os.O_CREATE
	}
	if pflags.Trunc {
		flag |= os.O_TRUNC
	}
	if pflags.Excl {
		flag |= os.O_EXCL
	}
	file, err := filesystem.OpenFile(request.Filepath, flag, 0o644)
	if err != nil {
		return nil, translate(err)
	}
	return &writeHandle{Handle: file, handler: h, path: files.Display(mustClean(request.Filepath))}, nil
}

func mustClean(raw string) string {
	relative, err := files.Clean(raw)
	if err != nil {
		return "."
	}
	return relative
}

// writeHandle meldet beim Schließen einmal, dass eine Datei geschrieben wurde.
type writeHandle struct {
	*files.Handle
	handler *handler
	path    string

	once    sync.Once
	written bool
	mu      sync.Mutex
}

func (w *writeHandle) WriteAt(p []byte, offset int64) (int, error) {
	n, err := w.Handle.WriteAt(p, offset)
	if n > 0 {
		w.mu.Lock()
		w.written = true
		w.mu.Unlock()
	}
	return n, translate(err)
}

func (w *writeHandle) Close() error {
	err := w.Handle.Close()
	w.once.Do(func() {
		w.mu.Lock()
		written := w.written
		w.mu.Unlock()
		if written {
			w.handler.record("server:sftp.write", map[string]string{"path": w.path})
		}
	})
	return err
}

// Filecmd führt Änderungen aus: Rechte und Zeiten, Umbenennen, Löschen, Ordner anlegen.
func (h *handler) Filecmd(request *sftp.Request) error {
	filesystem := h.server.Files()
	switch request.Method {
	case "Setstat":
		if err := h.allowed("file.update", true); err != nil {
			return err
		}
		return h.setstat(request)
	case "Rename":
		if err := h.allowed("file.update", true); err != nil {
			return err
		}
		if err := filesystem.Rename(request.Filepath, request.Target); err != nil {
			return translate(err)
		}
		h.record("server:sftp.rename", map[string]string{
			"from": files.Display(mustClean(request.Filepath)), "to": files.Display(mustClean(request.Target)),
		})
		return nil
	case "Rmdir", "Remove":
		if err := h.allowed("file.delete", true); err != nil {
			return err
		}
		info, err := filesystem.Info(request.Filepath, false)
		if err != nil {
			return translate(err)
		}
		if request.Method == "Rmdir" && !info.IsDir() {
			return errors.New(files.ErrNotDirectory.Message)
		}
		if request.Method == "Remove" && info.IsDir() {
			return errors.New(files.ErrIsDirectory.Message)
		}
		if err := filesystem.Delete(request.Filepath); err != nil {
			return translate(err)
		}
		h.record("server:sftp.delete", map[string]string{"path": files.Display(mustClean(request.Filepath))})
		return nil
	case "Mkdir":
		if err := h.allowed("file.create", true); err != nil {
			return err
		}
		if err := filesystem.CreateDirectory(request.Filepath); err != nil {
			return translate(err)
		}
		h.record("server:sftp.create-directory", map[string]string{"path": files.Display(mustClean(request.Filepath))})
		return nil
	}
	// Symlinks und Hardlinks gibt es über SFTP nicht.
	return errUnsupported
}

func (h *handler) setstat(request *sftp.Request) error {
	filesystem := h.server.Files()
	flags := request.AttrFlags()
	attrs := request.Attributes()
	if flags.Size {
		handle, err := filesystem.OpenFile(request.Filepath, os.O_WRONLY, 0)
		if err != nil {
			return translate(err)
		}
		truncateErr := handle.Truncate(int64(attrs.Size))
		closeErr := handle.Close()
		if truncateErr != nil {
			return translate(truncateErr)
		}
		if closeErr != nil {
			return translate(closeErr)
		}
	}
	if flags.Permissions {
		if err := filesystem.Chmod(request.Filepath, fs.FileMode(attrs.Mode)&fs.ModePerm); err != nil {
			return translate(err)
		}
	}
	if flags.Acmodtime {
		if err := filesystem.Chtimes(request.Filepath, time.Unix(int64(attrs.Atime), 0), time.Unix(int64(attrs.Mtime), 0)); err != nil {
			return translate(err)
		}
	}
	// Besitzer bleiben immer der Container-Nutzer; UID/GID werden übergangen.
	return nil
}

// Filelist beantwortet List, Stat und Readlink.
func (h *handler) Filelist(request *sftp.Request) (sftp.ListerAt, error) {
	if err := h.allowed("file.read", false); err != nil {
		return nil, err
	}
	filesystem := h.server.Files()
	switch request.Method {
	case "List":
		infos, err := filesystem.ReadDir(request.Filepath)
		if err != nil {
			return nil, translate(err)
		}
		return listerAt(infos), nil
	case "Stat":
		info, err := filesystem.Info(request.Filepath, true)
		if err != nil {
			return nil, translate(err)
		}
		return listerAt{info}, nil
	}
	return nil, errUnsupported
}

// Lstat liefert die Angaben, ohne Symlinks zu folgen.
func (h *handler) Lstat(request *sftp.Request) (sftp.ListerAt, error) {
	if err := h.allowed("file.read", false); err != nil {
		return nil, err
	}
	info, err := h.server.Files().Info(request.Filepath, false)
	if err != nil {
		return nil, translate(err)
	}
	return listerAt{info}, nil
}

type listerAt []fs.FileInfo

func (l listerAt) ListAt(target []os.FileInfo, offset int64) (int, error) {
	if offset >= int64(len(l)) {
		return 0, io.EOF
	}
	n := copy(target, l[offset:])
	if n < len(target) {
		return n, io.EOF
	}
	return n, nil
}
