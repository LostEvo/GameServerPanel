package files

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"log/slog"
	"os"
	"path"
	"slices"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"
	"unicode/utf8"
)

// MaxListEntries begrenzt die Einträge einer Ordnerliste.
const MaxListEntries = 10_000

// EditorMaxBytes ist die größte Datei, die der Editor öffnet und speichert.
const EditorMaxBytes = 5 * 1024 * 1024

// binarySniffBytes: so viele Byte prüft ReadContent auf Nullbytes.
const binarySniffBytes = 8192

// Quota rechnet den Speicherplatz eines Servers. Gemessen wird regelmäßig im Server; dazwischen
// verrechnet Adjust, was über Dateimanager, Upload oder SFTP hinzukommt oder wegfällt.
type Quota interface {
	// Available ist der freie Platz in Byte; ein negativer Wert bedeutet unbegrenzt.
	Available() int64
	// Adjust verrechnet geschriebene (+) oder gelöschte (−) Byte bis zur nächsten Messung.
	Adjust(delta int64)
}

// Unlimited ist ein Kontingent ohne Grenze (für Tests und Server ohne Disk-Limit).
type Unlimited struct{}

// Available meldet unbegrenzten Platz.
func (Unlimited) Available() int64 { return -1 }

// Adjust tut nichts.
func (Unlimited) Adjust(int64) {}

// Options beschreiben das Volume eines Servers.
type Options struct {
	// Root ist das Volume auf der Node (absolut).
	Root string
	// UID/GID: Besitzer neuer Dateien (der Container-Nutzer).
	UID, GID int
	Quota    Quota
	Denylist []string
	Logger   *slog.Logger
	Pull     PullOptions
}

// Filesystem sind die Dateien eines Servers.
type Filesystem struct {
	root   string
	uid    int
	gid    int
	quota  Quota
	logger *slog.Logger
	pull   PullOptions
	jobs   *jobRunner

	mu       sync.RWMutex
	denylist Denylist
}

// New erzeugt das Dateisystem eines Servers.
func New(opts Options) *Filesystem {
	quota := opts.Quota
	if quota == nil {
		quota = Unlimited{}
	}
	logger := opts.Logger
	if logger == nil {
		logger = slog.New(slog.DiscardHandler)
	}
	return &Filesystem{
		root:     opts.Root,
		uid:      opts.UID,
		gid:      opts.GID,
		quota:    quota,
		logger:   logger,
		pull:     opts.Pull.withDefaults(),
		jobs:     newJobRunner(),
		denylist: NewDenylist(opts.Denylist),
	}
}

// SetDenylist übernimmt geänderte Muster des Eggs.
func (f *Filesystem) SetDenylist(patterns []string) {
	list := NewDenylist(patterns)
	f.mu.Lock()
	f.denylist = list
	f.mu.Unlock()
}

// Denied meldet, ob ein relativer Pfad gesperrt ist.
func (f *Filesystem) Denied(relative string) bool {
	f.mu.RLock()
	defer f.mu.RUnlock()
	return f.denylist.Denied(relative)
}

func (f *Filesystem) hasDenylist() bool {
	f.mu.RLock()
	defer f.mu.RUnlock()
	return !f.denylist.Empty()
}

// Available ist der freie Platz bis zum Disk-Limit (−1 = unbegrenzt).
func (f *Filesystem) Available() int64 { return f.quota.Available() }

// Close bricht laufende Aufträge ab (Server gelöscht oder Daemon fährt herunter).
func (f *Filesystem) Close() {
	f.jobs.cancelAll()
}

// openRoot öffnet das Volume; fehlt es (noch nie installiert), wird es angelegt.
func (f *Filesystem) openRoot() (*os.Root, error) {
	root, err := os.OpenRoot(f.root)
	if errors.Is(err, fs.ErrNotExist) {
		if err := os.MkdirAll(f.root, 0o750); err != nil {
			return nil, err
		}
		if err := os.Lchown(f.root, f.uid, f.gid); err != nil {
			return nil, err
		}
		root, err = os.OpenRoot(f.root)
	}
	return root, err
}

// Entry ist ein Eintrag einer Ordnerliste (daemonFileEntrySchema in packages/shared).
type Entry struct {
	Name string `json:"name"`
	// Type ist "file", "directory" oder "other"; bei Symlinks der Typ des Ziels, "other" bei toten
	// Links und Zielen außerhalb des Volumes.
	Type        string    `json:"type"`
	Symlink     bool      `json:"symlink"`
	Size        int64     `json:"size"`
	Mode        string    `json:"mode"`
	Permissions string    `json:"permissions"`
	ModifiedAt  time.Time `json:"modifiedAt"`
	Denied      bool      `json:"denied"`
}

// Listing ist der Inhalt eines Ordners.
type Listing struct {
	Path      string  `json:"path"`
	Entries   []Entry `json:"entries"`
	Truncated bool    `json:"truncated"`
}

func entryType(mode fs.FileMode) string {
	switch {
	case mode.IsDir():
		return "directory"
	case mode.IsRegular():
		return "file"
	default:
		return "other"
	}
}

func (f *Filesystem) entry(root *os.Root, relative string, info fs.FileInfo) Entry {
	result := Entry{
		Name:        info.Name(),
		Type:        entryType(info.Mode()),
		Size:        info.Size(),
		Mode:        info.Mode().String(),
		Permissions: fmt.Sprintf("%03o", info.Mode().Perm()),
		ModifiedAt:  info.ModTime().UTC(),
		Denied:      f.Denied(relative),
	}
	if info.Mode()&fs.ModeSymlink != 0 {
		result.Symlink = true
		result.Type = "other"
		// os.Root folgt nur Links, die im Volume bleiben.
		if target, err := root.Stat(relative); err == nil {
			result.Type = entryType(target.Mode())
			result.Size = target.Size()
		}
	}
	if result.Type == "directory" && !result.Symlink {
		result.Size = 0
	}
	return result
}

// List liefert den Inhalt eines Ordners: Ordner zuerst, dann nach Name.
func (f *Filesystem) List(raw string) (Listing, error) {
	relative, err := Clean(raw)
	if err != nil {
		return Listing{}, err
	}
	root, err := f.openRoot()
	if err != nil {
		return Listing{}, err
	}
	defer root.Close()
	if f.Denied(relative) {
		return Listing{}, ErrDenied
	}
	dir, err := root.Open(relative)
	if err != nil {
		return Listing{}, mapError(err)
	}
	defer dir.Close()
	info, err := dir.Stat()
	if err != nil {
		return Listing{}, mapError(err)
	}
	if !info.IsDir() {
		return Listing{}, ErrNotDirectory
	}
	listing := Listing{Path: Display(relative), Entries: []Entry{}}
	for {
		batch, err := dir.ReadDir(512)
		for _, item := range batch {
			if len(listing.Entries) >= MaxListEntries {
				listing.Truncated = true
				break
			}
			itemInfo, infoErr := item.Info()
			if infoErr != nil {
				continue
			}
			listing.Entries = append(listing.Entries, f.entry(root, path.Join(relative, item.Name()), itemInfo))
		}
		if listing.Truncated || errors.Is(err, io.EOF) || len(batch) == 0 {
			break
		}
		if err != nil {
			return Listing{}, mapError(err)
		}
	}
	slices.SortFunc(listing.Entries, func(a, b Entry) int {
		if (a.Type == "directory") != (b.Type == "directory") {
			if a.Type == "directory" {
				return -1
			}
			return 1
		}
		if c := strings.Compare(strings.ToLower(a.Name), strings.ToLower(b.Name)); c != 0 {
			return c
		}
		return strings.Compare(a.Name, b.Name)
	})
	return listing, nil
}

// Stat liefert einen einzelnen Eintrag (ohne Symlinks aufzulösen, außer für Typ und Größe).
func (f *Filesystem) Stat(raw string) (Entry, error) {
	relative, err := Clean(raw)
	if err != nil {
		return Entry{}, err
	}
	root, err := f.openRoot()
	if err != nil {
		return Entry{}, err
	}
	defer root.Close()
	info, err := root.Lstat(relative)
	if err != nil {
		return Entry{}, mapError(err)
	}
	entry := f.entry(root, relative, info)
	if relative == "." {
		entry.Name = "/"
	}
	return entry, nil
}

// ReadDir liefert die Einträge eines Ordners wie Lstat (SFTP).
func (f *Filesystem) ReadDir(raw string) ([]fs.FileInfo, error) {
	relative, err := Clean(raw)
	if err != nil {
		return nil, err
	}
	if f.Denied(relative) {
		return nil, ErrDenied
	}
	root, err := f.openRoot()
	if err != nil {
		return nil, err
	}
	defer root.Close()
	dir, err := root.Open(relative)
	if err != nil {
		return nil, mapError(err)
	}
	defer dir.Close()
	entries, err := dir.ReadDir(MaxListEntries)
	if err != nil && !errors.Is(err, io.EOF) {
		return nil, mapError(err)
	}
	infos := make([]fs.FileInfo, 0, len(entries))
	for _, entry := range entries {
		if info, err := entry.Info(); err == nil {
			infos = append(infos, info)
		}
	}
	slices.SortFunc(infos, func(a, b fs.FileInfo) int { return strings.Compare(a.Name(), b.Name()) })
	return infos, nil
}

// Info liefert die Angaben zu einem Pfad; follow folgt Symlinks innerhalb des Volumes (SFTP).
func (f *Filesystem) Info(raw string, follow bool) (fs.FileInfo, error) {
	relative, err := Clean(raw)
	if err != nil {
		return nil, err
	}
	root, err := f.openRoot()
	if err != nil {
		return nil, err
	}
	defer root.Close()
	var info fs.FileInfo
	if follow {
		info, err = root.Stat(relative)
	} else {
		info, err = root.Lstat(relative)
	}
	return info, mapError(err)
}

// ReadContent liest eine Textdatei für den Editor (höchstens EditorMaxBytes).
func (f *Filesystem) ReadContent(raw string) ([]byte, Entry, error) {
	file, info, err := f.Open(raw)
	if err != nil {
		return nil, Entry{}, err
	}
	defer file.Close()
	if info.Size() > EditorMaxBytes {
		return nil, Entry{}, ErrTooLarge
	}
	data, err := io.ReadAll(io.LimitReader(file, EditorMaxBytes+1))
	if err != nil {
		return nil, Entry{}, mapError(err)
	}
	if len(data) > EditorMaxBytes {
		return nil, Entry{}, ErrTooLarge
	}
	if IsBinary(data) {
		return nil, Entry{}, ErrBinary
	}
	relative, _ := Clean(raw)
	return data, Entry{
		Name:        info.Name(),
		Type:        "file",
		Size:        int64(len(data)),
		Mode:        info.Mode().String(),
		Permissions: fmt.Sprintf("%03o", info.Mode().Perm()),
		ModifiedAt:  info.ModTime().UTC(),
		Denied:      f.Denied(relative),
	}, nil
}

// IsBinary erkennt Binärdaten an Nullbytes oder ungültigem UTF-8 im Anfang der Datei.
func IsBinary(data []byte) bool {
	sample := data
	if len(sample) > binarySniffBytes {
		sample = sample[:binarySniffBytes]
		// Ein am Rand abgeschnittenes Mehrbyte-Zeichen ist kein Hinweis auf Binärdaten.
		for i := 0; i < utf8.UTFMax && len(sample) > 0 && !utf8.Valid(sample); i++ {
			sample = sample[:len(sample)-1]
		}
	}
	return bytes.IndexByte(sample, 0) >= 0 || !utf8.Valid(sample)
}

// Open öffnet eine normale Datei zum Lesen (Download, Editor, Archiv).
func (f *Filesystem) Open(raw string) (*os.File, fs.FileInfo, error) {
	relative, err := Clean(raw)
	if err != nil {
		return nil, nil, err
	}
	if relative == "." {
		return nil, nil, ErrIsDirectory
	}
	if f.Denied(relative) {
		return nil, nil, ErrDenied
	}
	root, err := f.openRoot()
	if err != nil {
		return nil, nil, err
	}
	defer root.Close()
	file, err := root.OpenFile(relative, os.O_RDONLY|syscall.O_NONBLOCK, 0)
	if err != nil {
		return nil, nil, mapError(err)
	}
	info, err := file.Stat()
	if err != nil {
		file.Close()
		return nil, nil, mapError(err)
	}
	if info.IsDir() {
		file.Close()
		return nil, nil, ErrIsDirectory
	}
	if !info.Mode().IsRegular() {
		file.Close()
		return nil, nil, ErrNotRegular
	}
	return file, info, nil
}

// Write ersetzt den Inhalt einer Datei atomar (Editor, Panel). size ist die erwartete Länge oder −1.
// Die Rechte einer bestehenden Datei bleiben erhalten; neue Dateien bekommen 644.
func (f *Filesystem) Write(raw string, content io.Reader, size int64) (Entry, error) {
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
	root, err := f.openRoot()
	if err != nil {
		return Entry{}, err
	}
	defer root.Close()
	mode := fs.FileMode(0o644)
	var previous int64
	if info, err := root.Stat(relative); err == nil {
		if info.IsDir() {
			return Entry{}, ErrIsDirectory
		}
		if !info.Mode().IsRegular() {
			return Entry{}, ErrNotRegular
		}
		mode = info.Mode().Perm()
		previous = info.Size()
	} else if !errors.Is(err, fs.ErrNotExist) {
		return Entry{}, mapError(err)
	}
	limit := f.writeLimit(previous)
	if limit >= 0 && size > limit {
		return Entry{}, ErrDiskFull
	}
	if err := f.mkdirAll(root, parent(relative)); err != nil {
		return Entry{}, err
	}
	written, err := f.writeAtomic(root, relative, content, limit, mode)
	if err != nil {
		return Entry{}, err
	}
	f.quota.Adjust(written - previous)
	info, err := root.Lstat(relative)
	if err != nil {
		return Entry{}, mapError(err)
	}
	return f.entry(root, relative, info), nil
}

// writeLimit ist die größte Datei, die eine Datei der Größe previous ersetzen darf (−1 = unbegrenzt).
func (f *Filesystem) writeLimit(previous int64) int64 {
	available := f.quota.Available()
	if available < 0 {
		return -1
	}
	return max(available+previous, 0)
}

// writeAtomic schreibt in eine temporäre Datei im selben Ordner und benennt sie dann um.
func (f *Filesystem) writeAtomic(root *os.Root, relative string, content io.Reader, limit int64, mode fs.FileMode) (int64, error) {
	temp := path.Join(parent(relative), ".gsp-"+randomID()+".tmp")
	file, err := root.OpenFile(temp, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if err != nil {
		return 0, mapError(err)
	}
	written, copyErr := copyLimited(file, content, limit)
	closeErr := file.Close()
	if copyErr == nil {
		copyErr = closeErr
	}
	if copyErr == nil {
		copyErr = root.Chmod(temp, mode)
	}
	if copyErr == nil {
		copyErr = root.Lchown(temp, f.uid, f.gid)
	}
	if copyErr == nil {
		copyErr = root.Rename(temp, relative)
	}
	if copyErr != nil {
		_ = root.Remove(temp)
		return 0, mapError(copyErr)
	}
	return written, nil
}

// copyLimited kopiert höchstens limit Byte (−1 = unbegrenzt); mehr ergibt ErrDiskFull.
func copyLimited(dst io.Writer, src io.Reader, limit int64) (int64, error) {
	if limit < 0 {
		return io.Copy(dst, src)
	}
	written, err := io.Copy(dst, io.LimitReader(src, limit+1))
	if err != nil {
		return written, err
	}
	if written > limit {
		return written, ErrDiskFull
	}
	return written, nil
}

// CreateDirectory legt einen Ordner samt fehlender Elternordner an.
func (f *Filesystem) CreateDirectory(raw string) error {
	relative, err := Clean(raw)
	if err != nil {
		return err
	}
	if relative == "." {
		return ErrExists
	}
	if f.Denied(relative) {
		return ErrDenied
	}
	root, err := f.openRoot()
	if err != nil {
		return err
	}
	defer root.Close()
	if _, err := root.Lstat(relative); err == nil {
		return ErrExists
	}
	return f.mkdirAll(root, relative)
}

// mkdirAll legt fehlende Ordner an und gibt sie dem Container-Nutzer.
func (f *Filesystem) mkdirAll(root *os.Root, relative string) error {
	if relative == "." {
		return nil
	}
	parts := strings.Split(relative, "/")
	for depth := 1; depth <= len(parts); depth++ {
		current := strings.Join(parts[:depth], "/")
		info, err := root.Stat(current)
		if err == nil {
			if !info.IsDir() {
				return ErrNotDirectory
			}
			continue
		}
		if !errors.Is(err, fs.ErrNotExist) {
			return mapError(err)
		}
		if err := root.Mkdir(current, 0o755); err != nil && !errors.Is(err, fs.ErrExist) {
			return mapError(err)
		}
		if err := root.Lchown(current, f.uid, f.gid); err != nil {
			return mapError(err)
		}
	}
	return nil
}

// Rename verschiebt oder benennt um; das Ziel darf nicht existieren, fehlende Elternordner entstehen.
func (f *Filesystem) Rename(rawFrom, rawTo string) error {
	from, err := Clean(rawFrom)
	if err != nil {
		return err
	}
	to, err := Clean(rawTo)
	if err != nil {
		return err
	}
	if from == "." || to == "." {
		return ErrRootChange
	}
	if from == to {
		return nil
	}
	if within(to, from) {
		return ErrIntoItself
	}
	root, err := f.openRoot()
	if err != nil {
		return err
	}
	defer root.Close()
	if err := f.checkTree(root, from); err != nil {
		return err
	}
	if f.Denied(to) {
		return ErrDenied
	}
	if _, err := root.Lstat(from); err != nil {
		return mapError(err)
	}
	if _, err := root.Lstat(to); err == nil {
		return ErrExists
	}
	if err := f.mkdirAll(root, parent(to)); err != nil {
		return err
	}
	return mapError(root.Rename(from, to))
}

// checkTree lehnt einen Pfad ab, wenn er selbst oder etwas darunter gesperrt ist.
func (f *Filesystem) checkTree(root *os.Root, relative string) error {
	if f.Denied(relative) {
		return ErrDenied
	}
	if !f.hasDenylist() {
		return nil
	}
	info, err := root.Lstat(relative)
	if err != nil || !info.IsDir() {
		return nil
	}
	return fs.WalkDir(root.FS(), relative, func(current string, _ fs.DirEntry, err error) error {
		if err != nil {
			return nil
		}
		if f.Denied(current) {
			return ErrDenied
		}
		return nil
	})
}

// Copy kopiert eine Datei oder einen Ordner samt Inhalt; das Ziel darf nicht existieren.
func (f *Filesystem) Copy(ctx context.Context, rawFrom, rawTo string) error {
	from, err := Clean(rawFrom)
	if err != nil {
		return err
	}
	to, err := Clean(rawTo)
	if err != nil {
		return err
	}
	if from == "." || to == "." {
		return ErrRootChange
	}
	if within(to, from) {
		return ErrIntoItself
	}
	root, err := f.openRoot()
	if err != nil {
		return err
	}
	defer root.Close()
	if err := f.checkTree(root, from); err != nil {
		return err
	}
	if f.Denied(to) {
		return ErrDenied
	}
	info, err := root.Lstat(from)
	if err != nil {
		return mapError(err)
	}
	if _, err := root.Lstat(to); err == nil {
		return ErrExists
	}
	if err := f.mkdirAll(root, parent(to)); err != nil {
		return err
	}
	if !info.IsDir() {
		return f.copyEntry(ctx, root, from, to, info)
	}
	err = fs.WalkDir(root.FS(), from, func(current string, entry fs.DirEntry, err error) error {
		if err != nil {
			return mapError(err)
		}
		if ctx.Err() != nil {
			return ctx.Err()
		}
		entryInfo, err := entry.Info()
		if err != nil {
			return mapError(err)
		}
		target := to + strings.TrimPrefix(current, from)
		return f.copyEntry(ctx, root, current, target, entryInfo)
	})
	if err != nil {
		_ = f.removeCounted(root, to)
	}
	return err
}

// copyEntry kopiert einen einzelnen Eintrag: Ordner werden angelegt, Symlinks als Symlinks übernommen,
// Sonderdateien übergangen.
func (f *Filesystem) copyEntry(ctx context.Context, root *os.Root, from, to string, info fs.FileInfo) error {
	switch {
	case info.IsDir():
		if err := root.Mkdir(to, info.Mode().Perm()|0o700); err != nil {
			return mapError(err)
		}
		return mapError(root.Lchown(to, f.uid, f.gid))
	case info.Mode()&fs.ModeSymlink != 0:
		target, err := root.Readlink(from)
		if err != nil {
			return mapError(err)
		}
		if err := root.Symlink(target, to); err != nil {
			return mapError(err)
		}
		return mapError(root.Lchown(to, f.uid, f.gid))
	case info.Mode().IsRegular():
		source, err := root.OpenFile(from, os.O_RDONLY|syscall.O_NOFOLLOW, 0)
		if err != nil {
			return mapError(err)
		}
		defer source.Close()
		target, err := root.OpenFile(to, os.O_WRONLY|os.O_CREATE|os.O_EXCL, info.Mode().Perm())
		if err != nil {
			return mapError(err)
		}
		written, copyErr := copyLimited(target, contextReader{ctx: ctx, reader: source}, f.writeLimit(0))
		closeErr := target.Close()
		f.quota.Adjust(written)
		if copyErr == nil {
			copyErr = closeErr
		}
		if copyErr == nil {
			copyErr = root.Lchown(to, f.uid, f.gid)
		}
		return mapError(copyErr)
	default:
		return nil
	}
}

// Delete löscht eine Datei oder einen Ordner samt Inhalt.
func (f *Filesystem) Delete(raw string) error {
	relative, err := Clean(raw)
	if err != nil {
		return err
	}
	if relative == "." {
		return ErrRootChange
	}
	root, err := f.openRoot()
	if err != nil {
		return err
	}
	defer root.Close()
	if err := f.checkTree(root, relative); err != nil {
		return err
	}
	if _, err := root.Lstat(relative); err != nil {
		return mapError(err)
	}
	return f.removeCounted(root, relative)
}

// removeCounted löscht und verrechnet den frei gewordenen Platz.
func (f *Filesystem) removeCounted(root *os.Root, relative string) error {
	var freed int64
	_ = fs.WalkDir(root.FS(), relative, func(_ string, entry fs.DirEntry, err error) error {
		if err != nil {
			return nil
		}
		if info, infoErr := entry.Info(); infoErr == nil && info.Mode().IsRegular() {
			freed += info.Size()
		}
		return nil
	})
	if err := root.RemoveAll(relative); err != nil {
		return mapError(err)
	}
	f.quota.Adjust(-freed)
	return nil
}

// ParseMode liest Rechte als Oktalzahl ("755"); Sonderbits wie setuid sind nicht erlaubt.
func ParseMode(raw string) (fs.FileMode, error) {
	if len(raw) < 1 || len(raw) > 4 {
		return 0, ErrInvalidMode
	}
	value, err := strconv.ParseUint(raw, 8, 32)
	if err != nil || value > 0o777 {
		return 0, ErrInvalidMode
	}
	return fs.FileMode(value), nil
}

// Chmod setzt die Rechte einer Datei oder eines Ordners (nicht rekursiv, Symlinks werden nicht geändert).
func (f *Filesystem) Chmod(raw string, mode fs.FileMode) error {
	relative, err := Clean(raw)
	if err != nil {
		return err
	}
	if relative == "." {
		return ErrRootChange
	}
	if f.Denied(relative) {
		return ErrDenied
	}
	root, err := f.openRoot()
	if err != nil {
		return err
	}
	defer root.Close()
	info, err := root.Lstat(relative)
	if err != nil {
		return mapError(err)
	}
	if info.Mode()&fs.ModeSymlink != 0 {
		return ErrNotRegular
	}
	return mapError(root.Chmod(relative, mode&fs.ModePerm))
}

// Chtimes setzt Zugriffs- und Änderungszeit (SFTP "setstat").
func (f *Filesystem) Chtimes(raw string, atime, mtime time.Time) error {
	relative, err := Clean(raw)
	if err != nil {
		return err
	}
	if f.Denied(relative) {
		return ErrDenied
	}
	root, err := f.openRoot()
	if err != nil {
		return err
	}
	defer root.Close()
	return mapError(root.Chtimes(relative, atime, mtime))
}

// mapError übersetzt Fehler des Betriebssystems in Fehler mit Code; unbekannte bleiben erhalten.
func mapError(err error) error {
	if err == nil {
		return nil
	}
	var known *Error
	if errors.As(err, &known) {
		return known
	}
	switch {
	case errors.Is(err, fs.ErrNotExist):
		return ErrNotFound
	case errors.Is(err, fs.ErrExist):
		return ErrExists
	case errors.Is(err, syscall.ENOTDIR):
		return ErrNotDirectory
	case errors.Is(err, syscall.EISDIR):
		return ErrIsDirectory
	case errors.Is(err, syscall.ENOSPC), errors.Is(err, syscall.EDQUOT):
		return ErrDiskFull
	case errors.Is(err, syscall.ENAMETOOLONG), errors.Is(err, syscall.ELOOP), errors.Is(err, syscall.EXDEV):
		return ErrInvalidPath
	case errors.Is(err, context.Canceled), errors.Is(err, context.DeadlineExceeded):
		return err
	}
	// os.Root meldet Pfade außerhalb des Volumes mit einer eigenen Fehlermeldung.
	if strings.Contains(err.Error(), "path escapes from parent") {
		return ErrInvalidPath
	}
	return err
}

// contextReader bricht lange Kopiervorgänge ab, sobald der Kontext endet.
type contextReader struct {
	ctx    context.Context
	reader io.Reader
}

func (r contextReader) Read(p []byte) (int, error) {
	if err := r.ctx.Err(); err != nil {
		return 0, err
	}
	return r.reader.Read(p)
}

func randomID() string {
	buf := make([]byte, 12)
	_, _ = rand.Read(buf)
	return hex.EncodeToString(buf)
}
