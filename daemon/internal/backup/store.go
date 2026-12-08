// Package backup erstellt Backups von Server-Volumes, legt sie bei einem Ziel ab (lokal auf der Node oder
// über die eingebaute rclone-Bibliothek in S3, SFTP, OneDrive, Google Drive oder Dropbox) und spielt sie
// zurück.
package backup

import (
	"context"
	"errors"
	"fmt"
	"io"
	"maps"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"strings"
	"time"

	"github.com/rclone/rclone/fs"
	"github.com/rclone/rclone/fs/config/configmap"
	"github.com/rclone/rclone/fs/config/obscure"
	"github.com/rclone/rclone/fs/operations"

	// Ziele, die das Panel anbietet; local braucht rclone zum Zwischenspeichern von Uploads ohne bekannte Größe.
	_ "github.com/rclone/rclone/backend/drive"
	_ "github.com/rclone/rclone/backend/dropbox"
	_ "github.com/rclone/rclone/backend/local"
	_ "github.com/rclone/rclone/backend/onedrive"
	_ "github.com/rclone/rclone/backend/s3"
	_ "github.com/rclone/rclone/backend/sftp"
)

// Typen von Backup-Zielen, wie das Panel sie schickt.
const (
	TypeLocal    = "local"
	TypeS3       = "s3"
	TypeSFTP     = "sftp"
	TypeOneDrive = "onedrive"
	TypeGDrive   = "gdrive"
	TypeDropbox  = "dropbox"
)

// ErrObjectNotFound: Das Backup liegt nicht (mehr) beim Ziel.
var ErrObjectNotFound = errors.New("Backup beim Ziel nicht gefunden")

// Target beschreibt ein Ziel. Params sind rclone-Optionen des jeweiligen Typs (z. B. access_key_id bei S3);
// Path ist der Ordner beim Ziel, bei S3 mit dem Bucket vorne ("bucket/ordner").
type Target struct {
	Type   string            `json:"type"`
	Path   string            `json:"path"`
	Params map[string]string `json:"params"`
}

// Store legt Backups ab und liest sie wieder.
type Store interface {
	// Put schreibt den Datenstrom unter name und liefert die gespeicherte Größe.
	Put(ctx context.Context, name string, content io.Reader) (int64, error)
	// Open liest ein Backup; size ist −1, wenn das Ziel sie nicht kennt.
	Open(ctx context.Context, name string) (content io.ReadCloser, size int64, err error)
	// Delete entfernt ein Backup; fehlt es schon, ist das kein Fehler.
	Delete(ctx context.Context, name string) error
	// Changed liefert Optionen, die sich während der Nutzung geändert haben (erneuerte OAuth-Tokens).
	Changed() map[string]string
}

// rcloneTypes ordnet die Typen des Panels den rclone-Backends zu.
var rcloneTypes = map[string]string{
	TypeS3:       "s3",
	TypeSFTP:     "sftp",
	TypeOneDrive: "onedrive",
	TypeGDrive:   "drive",
	TypeDropbox:  "dropbox",
}

// paramName lässt nur rclone-Optionen in der üblichen Schreibweise zu.
var paramName = regexp.MustCompile(`^[a-z][a-z0-9_]{0,63}$`)

// forbiddenParams würden rclone Befehle ausführen oder lokale Dateien lesen lassen.
var forbiddenParams = map[string]bool{
	"ssh":                     true,
	"key_file":                true,
	"pubkey_file":             true,
	"known_hosts_file":        true,
	"server_command":          true,
	"service_account_file":    true,
	"shared_credentials_file": true,
	"env_auth":                true,
}

// Open liefert den Store für ein Ziel. localDir ist der Ordner für lokale Backups auf der Node.
func Open(ctx context.Context, target Target, localDir string) (Store, error) {
	if target.Type == TypeLocal {
		return &localStore{dir: localDir}, nil
	}
	backend, ok := rcloneTypes[target.Type]
	if !ok {
		return nil, fmt.Errorf("unbekannter Zieltyp %q", target.Type)
	}
	options := configmap.Simple{}
	for key, value := range target.Params {
		if !paramName.MatchString(key) || forbiddenParams[key] {
			return nil, fmt.Errorf("Option %q ist für Backup-Ziele nicht erlaubt", key)
		}
		options[key] = value
	}
	// rclone erwartet SFTP-Passwörter verschleiert
	if target.Type == TypeSFTP && options["pass"] != "" {
		obscured, err := obscure.Obscure(options["pass"])
		if err != nil {
			return nil, err
		}
		options["pass"] = obscured
	}
	root := strings.Trim(path.Clean("/"+target.Path), "/")
	info, err := fs.Find(backend)
	if err != nil {
		return nil, err
	}
	original := maps.Clone(options)
	remote, err := info.NewFs(ctx, "gsp-"+target.Type, root, options)
	if err != nil && !errors.Is(err, fs.ErrorIsFile) {
		return nil, err
	}
	return &rcloneStore{fs: remote, options: options, original: original}, nil
}

type localStore struct {
	dir string
}

func (s *localStore) file(name string) string { return filepath.Join(s.dir, name) }

func (s *localStore) Put(ctx context.Context, name string, content io.Reader) (int64, error) {
	if err := os.MkdirAll(s.dir, 0o700); err != nil {
		return 0, err
	}
	partial := s.file(name + ".part")
	file, err := os.OpenFile(partial, os.O_WRONLY|os.O_CREATE|os.O_TRUNC, 0o600)
	if err != nil {
		return 0, err
	}
	written, err := io.Copy(file, contextReader{ctx: ctx, reader: content})
	if syncErr := file.Sync(); err == nil {
		err = syncErr
	}
	if closeErr := file.Close(); err == nil {
		err = closeErr
	}
	if err == nil {
		err = os.Rename(partial, s.file(name))
	}
	if err != nil {
		_ = os.Remove(partial)
		return 0, err
	}
	return written, nil
}

func (s *localStore) Open(_ context.Context, name string) (io.ReadCloser, int64, error) {
	file, err := os.Open(s.file(name))
	if errors.Is(err, os.ErrNotExist) {
		return nil, 0, ErrObjectNotFound
	}
	if err != nil {
		return nil, 0, err
	}
	info, err := file.Stat()
	if err != nil {
		file.Close()
		return nil, 0, err
	}
	return file, info.Size(), nil
}

func (s *localStore) Delete(_ context.Context, name string) error {
	_ = os.Remove(s.file(name + ".part"))
	if err := os.Remove(s.file(name)); err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	return nil
}

func (s *localStore) Changed() map[string]string { return nil }

type rcloneStore struct {
	fs       fs.Fs
	options  configmap.Simple
	original configmap.Simple
}

func (s *rcloneStore) Put(ctx context.Context, name string, content io.Reader) (int64, error) {
	object, err := operations.Rcat(ctx, s.fs, name, io.NopCloser(contextReader{ctx: ctx, reader: content}), time.Now(), nil)
	if err != nil {
		return 0, err
	}
	return object.Size(), nil
}

func (s *rcloneStore) Open(ctx context.Context, name string) (io.ReadCloser, int64, error) {
	object, err := s.fs.NewObject(ctx, name)
	if errors.Is(err, fs.ErrorObjectNotFound) || errors.Is(err, fs.ErrorDirNotFound) {
		return nil, 0, ErrObjectNotFound
	}
	if err != nil {
		return nil, 0, err
	}
	reader, err := object.Open(ctx)
	if err != nil {
		return nil, 0, err
	}
	return reader, object.Size(), nil
}

func (s *rcloneStore) Delete(ctx context.Context, name string) error {
	object, err := s.fs.NewObject(ctx, name)
	if errors.Is(err, fs.ErrorObjectNotFound) || errors.Is(err, fs.ErrorDirNotFound) {
		return nil
	}
	if err != nil {
		return err
	}
	return object.Remove(ctx)
}

func (s *rcloneStore) Changed() map[string]string {
	changed := map[string]string{}
	for key, value := range s.options {
		if key == "pass" {
			continue
		}
		if s.original[key] != value {
			changed[key] = value
		}
	}
	if len(changed) == 0 {
		return nil
	}
	return changed
}

// contextReader bricht das Lesen ab, sobald der Kontext endet.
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

// RemovePartial löscht unfertige lokale Backups (*.part) nach einem Abbruch des Daemons.
func RemovePartial(localDir string) int {
	matches, err := filepath.Glob(filepath.Join(localDir, "*.tar.gz.part"))
	if err != nil {
		return 0
	}
	removed := 0
	for _, match := range matches {
		if os.Remove(match) == nil {
			removed++
		}
	}
	return removed
}
