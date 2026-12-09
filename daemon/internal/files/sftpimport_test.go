package files

import (
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"errors"
	"net"
	"os"
	"path/filepath"
	"strconv"
	"testing"
	"time"

	"github.com/pkg/sftp"
	"golang.org/x/crypto/ssh"
)

// startTestSFTP startet einen SFTP-Server auf 127.0.0.1, der dir ausliefert (Passwort "geheim").
func startTestSFTP(t *testing.T, dir string) (port int, fingerprint string) {
	t.Helper()
	_, private, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	signer, err := ssh.NewSignerFromKey(private)
	if err != nil {
		t.Fatal(err)
	}
	config := &ssh.ServerConfig{
		PasswordCallback: func(meta ssh.ConnMetadata, password []byte) (*ssh.Permissions, error) {
			if meta.User() == "max#a1b2c3d4" && string(password) == "geheim" {
				return nil, nil
			}
			return nil, errors.New("abgelehnt")
		},
	}
	config.AddHostKey(signer)
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = listener.Close() })
	go func() {
		for {
			conn, err := listener.Accept()
			if err != nil {
				return
			}
			go func() {
				defer conn.Close()
				_, channels, requests, err := ssh.NewServerConn(conn, config)
				if err != nil {
					return
				}
				go ssh.DiscardRequests(requests)
				for incoming := range channels {
					channel, reqs, err := incoming.Accept()
					if err != nil {
						continue
					}
					go func() {
						for req := range reqs {
							_ = req.Reply(req.Type == "subsystem" && string(req.Payload[4:]) == "sftp", nil)
						}
					}()
					server, err := sftp.NewServer(channel, sftp.WithServerWorkingDirectory(dir))
					if err == nil {
						_ = server.Serve()
					}
					_ = channel.Close()
				}
			}()
		}
	}()
	return listener.Addr().(*net.TCPAddr).Port, ssh.FingerprintSHA256(signer.PublicKey())
}

func sftpRemote(t *testing.T) string {
	t.Helper()
	remote := t.TempDir()
	writeFile(t, remote, "server.properties", "motd=Hallo")
	writeFile(t, remote, "world/level.dat", "level")
	writeFile(t, remote, "world/region/r.0.0.mca", "region-data")
	writeFile(t, remote, "secret.key", "nicht kopieren")
	if err := os.Symlink("/etc/passwd", filepath.Join(remote, "link")); err != nil {
		t.Fatal(err)
	}
	return remote
}

func TestSFTPImportCopiesTree(t *testing.T) {
	remote := sftpRemote(t)
	port, fingerprint := startTestSFTP(t, remote)
	f, dir := newTestFS(t, nil, "secret.key")
	writeFile(t, dir, "server.properties", "alt")
	source := SFTPSource{Host: "127.0.0.1", Port: port, Username: "max#a1b2c3d4", Password: "geheim",
		Path: remote, HostKey: fingerprint}
	skipped, err := f.ImportSFTP(context.Background(), source, "/", nil)
	if err != nil {
		t.Fatal(err)
	}
	// secret.key (Denylist) und der Symlink werden übersprungen
	if skipped != 2 {
		t.Fatalf("skipped = %d, erwartet 2", skipped)
	}
	for name, want := range map[string]string{
		"server.properties":      "motd=Hallo",
		"world/level.dat":        "level",
		"world/region/r.0.0.mca": "region-data",
	} {
		got, err := os.ReadFile(filepath.Join(dir, name))
		if err != nil || string(got) != want {
			t.Fatalf("%s = %q, %v", name, got, err)
		}
	}
	for _, name := range []string{"secret.key", "link"} {
		if _, err := os.Lstat(filepath.Join(dir, name)); !errors.Is(err, os.ErrNotExist) {
			t.Fatalf("%s wurde übernommen", name)
		}
	}
}

func TestSFTPImportAsJob(t *testing.T) {
	remote := sftpRemote(t)
	port, _ := startTestSFTP(t, remote)
	f, dir := newTestFS(t, nil)
	job, err := f.StartSFTPImport(SFTPSource{Host: "127.0.0.1", Port: port, Username: "max#a1b2c3d4",
		Password: "geheim", Path: remote}, "/import")
	if err != nil {
		t.Fatal(err)
	}
	if job.Kind != JobSFTP || job.Source != "sftp://max#a1b2c3d4@127.0.0.1:"+strconv.Itoa(port)+"/"+remote[1:] {
		t.Fatalf("job = %+v", job)
	}
	deadline := time.Now().Add(10 * time.Second)
	for {
		jobs := f.Jobs()
		if jobs[0].Status != JobRunning {
			if jobs[0].Status != JobCompleted || jobs[0].Done != jobs[0].Total || jobs[0].Total == 0 {
				t.Fatalf("job = %+v", jobs[0])
			}
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("Auftrag endet nicht")
		}
		time.Sleep(20 * time.Millisecond)
	}
	if _, err := os.Stat(filepath.Join(dir, "import/world/level.dat")); err != nil {
		t.Fatal(err)
	}
}

func TestSFTPImportErrors(t *testing.T) {
	remote := sftpRemote(t)
	port, _ := startTestSFTP(t, remote)
	f, _ := newTestFS(t, nil)
	base := SFTPSource{Host: "127.0.0.1", Port: port, Username: "max#a1b2c3d4", Password: "geheim", Path: remote}

	wrong := base
	wrong.Password = "falsch"
	if _, err := f.ImportSFTP(context.Background(), wrong, "/", nil); !isCode(err, ErrRemote.Code) {
		t.Fatalf("falsches Passwort: %v", err)
	}
	key := base
	key.HostKey = "SHA256:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
	if _, err := f.ImportSFTP(context.Background(), key, "/", nil); !isCode(err, ErrRemote.Code) {
		t.Fatalf("falscher Host-Schlüssel: %v", err)
	}
	missing := base
	missing.Path = filepath.Join(remote, "gibt-es-nicht")
	if _, err := f.ImportSFTP(context.Background(), missing, "/", nil); !isCode(err, ErrRemote.Code) {
		t.Fatalf("fehlender Ordner: %v", err)
	}

	// Zu wenig Speicherplatz
	small, _ := newTestFS(t, &testQuota{limit: 10})
	if _, err := small.ImportSFTP(context.Background(), base, "/", nil); !errors.Is(err, ErrDiskFull) {
		t.Fatalf("Speicherplatz: %v", err)
	}

	// Private Ziele nur mit AllowPrivate
	strict := New(Options{Root: t.TempDir(), UID: os.Getuid(), GID: os.Getgid()})
	t.Cleanup(strict.Close)
	if _, err := strict.ImportSFTP(context.Background(), base, "/", nil); !isCode(err, ErrInvalidURL.Code) {
		t.Fatalf("privates Ziel: %v", err)
	}
	allowed := base
	allowed.AllowPrivate = true
	if _, err := strict.ImportSFTP(context.Background(), allowed, "/", nil); err != nil {
		t.Fatalf("privates Ziel mit AllowPrivate: %v", err)
	}

	for _, invalid := range []SFTPSource{
		{Host: "", Port: 22, Username: "a", Password: "b"},
		{Host: "h", Port: 0, Username: "a", Password: "b"},
		{Host: "h", Port: 22, Username: "", Password: "b"},
		{Host: "h", Port: 22, Username: "a"},
		{Host: "h", Port: 22, Username: "a", Password: "b", HostKey: "MD5:xx"},
	} {
		if _, err := f.StartSFTPImport(invalid, "/"); !isCode(err, ErrInvalidURL.Code) {
			t.Fatalf("%+v: %v", invalid, err)
		}
	}
}

func isCode(err error, code string) bool {
	var known *Error
	return errors.As(err, &known) && known.Code == code
}
