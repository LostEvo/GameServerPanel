package files

import (
	"archive/tar"
	"archive/zip"
	"compress/bzip2"
	"compress/flate"
	"compress/gzip"
	"context"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path"
	"strings"
	"syscall"
	"time"
)

// Archivformate zum Packen.
const (
	FormatZip   = "zip"
	FormatTarGz = "tar.gz"
)

// maxArchiveEntries begrenzt die Einträge eines Archivs beim Entpacken.
const maxArchiveEntries = 100_000

// diskReserveBytes bleibt beim Entpacken ohne Disk-Limit auf der Node frei.
const diskReserveBytes = 512 * 1024 * 1024

// Progress meldet den Fortschritt eines Auftrags.
type Progress interface {
	SetTotal(total int64)
	Add(delta int64)
}

type noProgress struct{}

func (noProgress) SetTotal(int64) {}
func (noProgress) Add(int64)      {}

// ArchiveResult beschreibt ein gepacktes oder entpacktes Archiv.
type ArchiveResult struct {
	// Path ist das neue Archiv bzw. der Zielordner (Schreibweise für Nutzer).
	Path string
	// Skipped zählt übergangene Einträge (Symlinks, Sonderdateien, unsichere oder gesperrte Pfade).
	Skipped int
}

// ArchiveName schlägt einen freien Namen für ein neues Archiv vor.
func ArchiveName(now time.Time, format string) string {
	return "archive-" + now.UTC().Format("2006-01-02_150405") + "." + format
}

// Compress packt Einträge eines Ordners in ein neues Archiv im selben Ordner.
func (f *Filesystem) Compress(ctx context.Context, rawDir string, names []string, format string, progress Progress) (ArchiveResult, error) {
	if progress == nil {
		progress = noProgress{}
	}
	if format != FormatZip && format != FormatTarGz {
		return ArchiveResult{}, failure(ErrArchive, "Unbekanntes Format; erlaubt sind zip und tar.gz.")
	}
	dir, err := Clean(rawDir)
	if err != nil {
		return ArchiveResult{}, err
	}
	if len(names) == 0 {
		return ArchiveResult{}, ErrNotFound
	}
	root, err := f.openRoot()
	if err != nil {
		return ArchiveResult{}, err
	}
	defer root.Close()
	items := make([]string, 0, len(names))
	var total int64
	for _, name := range names {
		if !ValidName(name) {
			return ArchiveResult{}, ErrInvalidPath
		}
		item := path.Join(dir, name)
		if _, err := root.Lstat(item); err != nil {
			return ArchiveResult{}, mapError(err)
		}
		if err := f.checkTree(root, item); err != nil {
			return ArchiveResult{}, err
		}
		_ = fs.WalkDir(root.FS(), item, func(_ string, entry fs.DirEntry, err error) error {
			if err == nil && entry.Type().IsRegular() {
				if info, infoErr := entry.Info(); infoErr == nil {
					total += info.Size()
				}
			}
			return nil
		})
		items = append(items, item)
	}
	progress.SetTotal(total)

	output, err := f.uniqueName(root, path.Join(dir, ArchiveName(time.Now(), format)))
	if err != nil {
		return ArchiveResult{}, err
	}
	if f.Denied(output) {
		return ArchiveResult{}, ErrDenied
	}
	// Erst unter einem temporären Namen schreiben, damit ein halbfertiges Archiv
	// weder gelistet noch entpackt werden kann.
	temp := path.Join(dir, ".gsp-"+randomID()+".tmp")
	file, err := root.OpenFile(temp, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o644)
	if err != nil {
		return ArchiveResult{}, mapError(err)
	}
	counter := &limitedWriter{writer: file, limit: f.writeLimit(0)}
	var skipped int
	switch format {
	case FormatZip:
		skipped, err = f.writeZip(ctx, root, dir, items, temp, counter, progress)
	default:
		skipped, err = f.writeTarGz(ctx, root, dir, items, temp, counter, progress)
	}
	closeErr := file.Close()
	if err == nil {
		err = closeErr
	}
	if err == nil {
		err = root.Lchown(temp, f.uid, f.gid)
	}
	if err == nil {
		// Der Name kann inzwischen belegt sein; dann den nächsten freien wählen.
		if output, err = f.uniqueName(root, output); err == nil {
			err = root.Rename(temp, output)
		}
	}
	if err != nil {
		_ = root.Remove(temp)
		return ArchiveResult{}, mapError(err)
	}
	f.quota.Adjust(counter.written)
	return ArchiveResult{Path: Display(output), Skipped: skipped}, nil
}

// uniqueName hängt " (2)", " (3)" … an, bis der Name frei ist.
func (f *Filesystem) uniqueName(root *os.Root, relative string) (string, error) {
	if _, err := root.Lstat(relative); errors.Is(err, fs.ErrNotExist) {
		return relative, nil
	}
	dir, base := path.Split(relative)
	stem, ext := splitExtension(base)
	for i := 2; i < 1000; i++ {
		candidate := path.Join(dir, fmt.Sprintf("%s (%d)%s", stem, i, ext))
		if _, err := root.Lstat(candidate); errors.Is(err, fs.ErrNotExist) {
			return candidate, nil
		}
	}
	return "", ErrExists
}

// splitExtension trennt mehrteilige Endungen wie ".tar.gz" mit ab.
func splitExtension(name string) (string, string) {
	lower := strings.ToLower(name)
	for _, ext := range []string{".tar.gz", ".tar.bz2"} {
		if strings.HasSuffix(lower, ext) && len(name) > len(ext) {
			return name[:len(name)-len(ext)], name[len(name)-len(ext):]
		}
	}
	ext := path.Ext(name)
	if ext == name {
		return name, ""
	}
	return strings.TrimSuffix(name, ext), ext
}

// archiveWalk ruft visit für jeden Eintrag unter items auf; Namen relativ zu dir.
func (f *Filesystem) archiveWalk(ctx context.Context, root *os.Root, dir string, items []string, output string,
	visit func(current, name string, info fs.FileInfo) error) error {
	for _, item := range items {
		err := fs.WalkDir(root.FS(), item, func(current string, entry fs.DirEntry, err error) error {
			if err != nil {
				return mapError(err)
			}
			if ctx.Err() != nil {
				return ctx.Err()
			}
			if current == output {
				return nil
			}
			info, err := entry.Info()
			if err != nil {
				return mapError(err)
			}
			name := strings.TrimPrefix(current, dir+"/")
			if dir == "." {
				name = current
			}
			return visit(current, name, info)
		})
		if err != nil {
			return err
		}
	}
	return nil
}

func (f *Filesystem) writeZip(ctx context.Context, root *os.Root, dir string, items []string, output string,
	out io.Writer, progress Progress) (int, error) {
	writer := zip.NewWriter(out)
	writer.RegisterCompressor(zip.Deflate, func(w io.Writer) (io.WriteCloser, error) {
		return flate.NewWriter(w, flate.DefaultCompression)
	})
	skipped := 0
	err := f.archiveWalk(ctx, root, dir, items, output, func(current, name string, info fs.FileInfo) error {
		if !info.IsDir() && !info.Mode().IsRegular() {
			skipped++
			return nil
		}
		header, err := zip.FileInfoHeader(info)
		if err != nil {
			return err
		}
		header.Name = name
		if info.IsDir() {
			header.Name += "/"
			_, err := writer.CreateHeader(header)
			return err
		}
		header.Method = zip.Deflate
		target, err := writer.CreateHeader(header)
		if err != nil {
			return err
		}
		return copyFileTo(ctx, root, current, target, progress)
	})
	if closeErr := writer.Close(); err == nil {
		err = closeErr
	}
	return skipped, err
}

func (f *Filesystem) writeTarGz(ctx context.Context, root *os.Root, dir string, items []string, output string,
	out io.Writer, progress Progress) (int, error) {
	compressor := gzip.NewWriter(out)
	writer := tar.NewWriter(compressor)
	skipped := 0
	err := f.archiveWalk(ctx, root, dir, items, output, func(current, name string, info fs.FileInfo) error {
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
		header.Name = name
		if info.IsDir() {
			header.Name += "/"
		}
		// Besitzer im Archiv sind auf anderen Systemen bedeutungslos.
		header.Uid, header.Gid, header.Uname, header.Gname = 0, 0, "", ""
		if err := writer.WriteHeader(header); err != nil {
			return err
		}
		if !info.Mode().IsRegular() {
			return nil
		}
		return copyFileTo(ctx, root, current, writer, progress)
	})
	if closeErr := writer.Close(); err == nil {
		err = closeErr
	}
	if closeErr := compressor.Close(); err == nil {
		err = closeErr
	}
	return skipped, err
}

func copyFileTo(ctx context.Context, root *os.Root, relative string, target io.Writer, progress Progress) error {
	source, err := root.OpenFile(relative, os.O_RDONLY|syscall.O_NOFOLLOW, 0)
	if err != nil {
		return mapError(err)
	}
	defer source.Close()
	_, err = io.Copy(target, &progressReader{reader: contextReader{ctx: ctx, reader: source}, progress: progress})
	return err
}

// limitedWriter zählt geschriebene Byte und bricht über dem Limit (−1 = unbegrenzt) mit ErrDiskFull ab.
type limitedWriter struct {
	writer  io.Writer
	limit   int64
	written int64
}

func (w *limitedWriter) Write(p []byte) (int, error) {
	if w.limit >= 0 && w.written+int64(len(p)) > w.limit {
		return 0, ErrDiskFull
	}
	n, err := w.writer.Write(p)
	w.written += int64(n)
	return n, err
}

type progressReader struct {
	reader   io.Reader
	progress Progress
}

func (r *progressReader) Read(p []byte) (int, error) {
	n, err := r.reader.Read(p)
	if n > 0 {
		r.progress.Add(int64(n))
	}
	return n, err
}

type progressReaderAt struct {
	reader   io.ReaderAt
	progress Progress
}

func (r *progressReaderAt) ReadAt(p []byte, offset int64) (int, error) {
	n, err := r.reader.ReadAt(p, offset)
	if n > 0 {
		r.progress.Add(int64(n))
	}
	return n, err
}

// ArchiveFormat erkennt das Format an der Endung: "zip", "tar", "tar.gz" oder "tar.bz2".
func ArchiveFormat(name string) (string, bool) {
	lower := strings.ToLower(name)
	switch {
	case strings.HasSuffix(lower, ".zip"):
		return "zip", true
	case strings.HasSuffix(lower, ".tar.gz"), strings.HasSuffix(lower, ".tgz"):
		return "tar.gz", true
	case strings.HasSuffix(lower, ".tar.bz2"), strings.HasSuffix(lower, ".tbz2"):
		return "tar.bz2", true
	case strings.HasSuffix(lower, ".tar"):
		return "tar", true
	}
	return "", false
}

// extractor schreibt Einträge eines Archivs sicher in den Zielordner.
type extractor struct {
	// system: Wiederherstellung eines Backups; die Denylist des Eggs gilt dann nicht.
	system   bool
	fs       *Filesystem
	root     *os.Root
	dest     string
	limit    int64
	written  int64
	entries  int
	skipped  int
	modTimes map[string]time.Time
	// strip entfernt so viele führende Pfadteile je Eintrag (GitHub-Archive: "<owner>-<repo>-<sha>/").
	strip int
	// subdir: nur Einträge unter diesem Ordner (nach strip) übernehmen, ohne den Ordner selbst; matched zählt sie.
	subdir  string
	matched int
	// seen sammelt geschriebene Pfade samt Elternordnern, wenn Fremdes danach entfernt werden soll.
	seen map[string]bool
	// entries meldet jede Datei im übernommenen Teil des Archivs (optional, für Fortschrittsanzeigen).
	entryProgress EntryProgress
	// inSource: Der zuletzt geprüfte Eintrag liegt im übernommenen Teil (nach strip und subdir).
	inSource bool
}

// EntryProgress erfährt beim Entpacken jede reguläre Datei im übernommenen Teil des Archivs mit ihrer
// Größe – geschrieben oder übergangen (gesperrt, ungültig), damit ein Fortschritt 100 % erreichen kann.
type EntryProgress interface {
	FileDone(size int64)
}

// Decompress entpackt ein Archiv in einen Ordner. Bestehende Dateien werden überschrieben; Symlinks,
// Hardlinks, Sonderdateien sowie Einträge mit absoluten Pfaden, "..", oder gesperrten Zielen werden
// übergangen. Geschrieben wird höchstens so viel, wie Speicherplatz frei ist (Schutz vor Zip-Bomben).
func (f *Filesystem) Decompress(ctx context.Context, rawArchive, rawDest string, progress Progress) (ArchiveResult, error) {
	if progress == nil {
		progress = noProgress{}
	}
	archivePath, err := Clean(rawArchive)
	if err != nil {
		return ArchiveResult{}, err
	}
	format, ok := ArchiveFormat(archivePath)
	if !ok {
		return ArchiveResult{}, failure(ErrArchive, "Unbekanntes Archivformat; unterstützt werden zip, tar, tar.gz und tar.bz2.")
	}
	dest, err := Clean(rawDest)
	if err != nil {
		return ArchiveResult{}, err
	}
	if f.Denied(dest) {
		return ArchiveResult{}, ErrDenied
	}
	file, info, err := f.Open(rawArchive)
	if err != nil {
		return ArchiveResult{}, err
	}
	defer file.Close()
	progress.SetTotal(info.Size())
	root, err := f.openRoot()
	if err != nil {
		return ArchiveResult{}, err
	}
	defer root.Close()
	if err := f.mkdirAll(root, dest); err != nil {
		return ArchiveResult{}, err
	}
	x := &extractor{fs: f, root: root, dest: dest, limit: f.extractLimit(), modTimes: map[string]time.Time{}}
	switch format {
	case "zip":
		err = x.zip(ctx, &progressReaderAt{reader: file, progress: progress}, info.Size())
	default:
		var reader io.Reader = &progressReader{reader: contextReader{ctx: ctx, reader: file}, progress: progress}
		switch format {
		case "tar.gz":
			gz, gzErr := gzip.NewReader(reader)
			if gzErr != nil {
				return ArchiveResult{}, ErrArchive
			}
			defer gz.Close()
			reader = gz
		case "tar.bz2":
			reader = bzip2.NewReader(reader)
		}
		err = x.tar(ctx, reader)
	}
	f.quota.Adjust(x.written)
	// Änderungszeiten der Ordner erst am Ende setzen, weil neue Dateien sie sonst wieder ändern.
	for dir, mtime := range x.modTimes {
		_ = root.Chtimes(dir, mtime, mtime)
	}
	if err != nil {
		return ArchiveResult{}, err
	}
	return ArchiveResult{Path: Display(dest), Skipped: x.skipped}, nil
}

// extractLimit ist der Platz für entpackte Daten: Disk-Limit des Servers oder, ohne Limit, der freie
// Platz auf der Node abzüglich einer Reserve.
func (f *Filesystem) extractLimit() int64 {
	if limit := f.writeLimit(0); limit >= 0 {
		return limit
	}
	var stat syscall.Statfs_t
	if err := syscall.Statfs(f.root, &stat); err != nil {
		return -1
	}
	free := int64(stat.Bavail) * int64(stat.Bsize)
	return max(free-diskReserveBytes, 0)
}

func (x *extractor) zip(ctx context.Context, reader io.ReaderAt, size int64) error {
	archive, err := zip.NewReader(reader, size)
	if err != nil {
		return ErrArchive
	}
	for _, entry := range archive.File {
		if err := ctx.Err(); err != nil {
			return err
		}
		mode := entry.Mode()
		if entry.FileInfo().IsDir() || strings.HasSuffix(entry.Name, "/") {
			if err := x.directory(entry.Name, entry.Modified); err != nil {
				return err
			}
			continue
		}
		if !mode.IsRegular() {
			x.skipped++
			continue
		}
		err := func() error {
			content, err := entry.Open()
			if err != nil {
				return ErrArchive
			}
			defer content.Close()
			return x.file(entry.Name, mode.Perm(), entry.Modified, content)
		}()
		if err != nil {
			return err
		}
	}
	return nil
}

func (x *extractor) tar(ctx context.Context, reader io.Reader) error {
	archive := tar.NewReader(reader)
	for {
		if err := ctx.Err(); err != nil {
			return err
		}
		header, err := archive.Next()
		if errors.Is(err, io.EOF) {
			return nil
		}
		if err != nil {
			if ctxErr := ctx.Err(); ctxErr != nil {
				return ctxErr
			}
			return ErrArchive
		}
		switch header.Typeflag {
		case tar.TypeDir:
			if err := x.directory(header.Name, header.ModTime); err != nil {
				return err
			}
		case tar.TypeReg:
			if err := x.file(header.Name, fs.FileMode(header.Mode).Perm(), header.ModTime, archive); err != nil {
				return err
			}
			if x.entryProgress != nil && x.inSource {
				x.entryProgress.FileDone(header.Size)
			}
		case tar.TypeXGlobalHeader:
			continue
		default:
			x.skipped++
		}
	}
}

// target prüft den Namen eines Eintrags und liefert den Pfad relativ zum Volume ("" = übergehen).
func (x *extractor) target(name string) (string, error) {
	x.inSource = false
	x.entries++
	if x.entries > maxArchiveEntries {
		return "", failure(ErrArchive, "Das Archiv hat zu viele Einträge.")
	}
	name = strings.ReplaceAll(name, "\\", "/")
	if x.strip > 0 {
		parts := strings.SplitN(strings.TrimPrefix(name, "./"), "/", x.strip+1)
		if len(parts) <= x.strip || parts[x.strip] == "" {
			// Der gemeinsame Oberordner selbst: nichts anzulegen
			return "", nil
		}
		name = parts[x.strip]
	}
	if x.subdir != "" {
		trimmed := strings.TrimPrefix(name, "./")
		if trimmed == x.subdir || trimmed == x.subdir+"/" {
			x.matched++
			return "", nil
		}
		if !strings.HasPrefix(trimmed, x.subdir+"/") {
			// Anderer Teil des Repositories: bewusst nicht übernommen, also nicht "übergangen"
			return "", nil
		}
		x.matched++
		name = strings.TrimPrefix(trimmed, x.subdir+"/")
	}
	x.inSource = true
	if name == "" || strings.HasPrefix(name, "/") || strings.ContainsRune(name, 0) || (len(name) > 1 && name[1] == ':') {
		x.skipped++
		return "", nil
	}
	for _, part := range strings.Split(strings.TrimSuffix(name, "/"), "/") {
		if part == ".." {
			x.skipped++
			return "", nil
		}
	}
	relative, err := Clean(path.Join(Display(x.dest), name))
	if err != nil || relative == x.dest || !within(relative, x.dest) || (!x.system && x.fs.Denied(relative)) {
		x.skipped++
		return "", nil
	}
	return relative, nil
}

func (x *extractor) directory(name string, modTime time.Time) error {
	relative, err := x.target(name)
	if err != nil || relative == "" {
		return err
	}
	if err := x.fs.mkdirAll(x.root, relative); err != nil {
		if errors.Is(err, ErrNotDirectory) {
			x.skipped++
			return nil
		}
		return err
	}
	if !modTime.IsZero() {
		x.modTimes[relative] = modTime
	}
	x.markSeen(relative)
	return nil
}

// markSeen merkt sich einen Pfad und seine Elternordner bis zum Ziel.
func (x *extractor) markSeen(relative string) {
	if x.seen == nil {
		return
	}
	for current := relative; current != x.dest && current != "." && !x.seen[current]; current = parent(current) {
		x.seen[current] = true
	}
}

func (x *extractor) file(name string, perm fs.FileMode, modTime time.Time, content io.Reader) error {
	relative, err := x.target(name)
	if err != nil || relative == "" {
		return err
	}
	if err := x.fs.mkdirAll(x.root, parent(relative)); err != nil {
		if errors.Is(err, ErrNotDirectory) {
			x.skipped++
			return nil
		}
		return err
	}
	var previous int64
	if info, err := x.root.Lstat(relative); err == nil {
		if !info.Mode().IsRegular() {
			// Ordner, Symlinks und Sonderdateien am Ziel werden nicht ersetzt.
			x.skipped++
			return nil
		}
		previous = info.Size()
	}
	// Ausführbar bleibt, was es war; Schreibrechte für andere werden nie übernommen.
	mode := (perm & 0o755) | 0o600
	file, err := x.root.OpenFile(relative, os.O_WRONLY|os.O_CREATE|os.O_TRUNC|syscall.O_NOFOLLOW, mode)
	if err != nil {
		if errors.Is(err, syscall.ELOOP) {
			x.skipped++
			return nil
		}
		return mapError(err)
	}
	remaining := int64(-1)
	if x.limit >= 0 {
		remaining = max(x.limit-x.written+previous, 0)
	}
	written, copyErr := copyLimited(file, content, remaining)
	closeErr := file.Close()
	x.written += written - previous
	if copyErr == nil {
		copyErr = closeErr
	}
	if copyErr != nil {
		if errors.Is(copyErr, ErrDiskFull) {
			_ = x.root.Remove(relative)
			x.written -= written
			return ErrDiskFull
		}
		var known *Error
		if errors.As(copyErr, &known) || errors.Is(copyErr, context.Canceled) {
			return copyErr
		}
		return ErrArchive
	}
	if err := x.root.Chmod(relative, mode); err != nil {
		return mapError(err)
	}
	if err := x.root.Lchown(relative, x.fs.uid, x.fs.gid); err != nil {
		return mapError(err)
	}
	if !modTime.IsZero() {
		_ = x.root.Chtimes(relative, modTime, modTime)
	}
	x.markSeen(relative)
	return nil
}
