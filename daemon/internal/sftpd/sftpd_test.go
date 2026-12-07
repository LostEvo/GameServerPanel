package sftpd

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"errors"
	"io"
	"log/slog"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/pkg/sftp"
	"golang.org/x/crypto/ssh"

	"github.com/lostevo/gameserverpanel/daemon/internal/panel"
	"github.com/lostevo/gameserverpanel/daemon/internal/server"
	"github.com/lostevo/gameserverpanel/daemon/internal/server/servertest"
)

const testServerUUID = "9f1c2b7e-4d3a-4f5b-8c6d-1e2f3a4b5c6d"

var allFilePermissions = []string{"file.read", "file.read-content", "file.create", "file.update", "file.delete", "file.sftp"}

type fakeAuth struct {
	mu        sync.Mutex
	key       ssh.PublicKey
	requests  []panel.SFTPAuthRequest
	responses map[string][]string
}

func (a *fakeAuth) SFTPAuth(_ context.Context, request panel.SFTPAuthRequest) (panel.SFTPAuthResult, error) {
	a.mu.Lock()
	defer a.mu.Unlock()
	a.requests = append(a.requests, request)
	permissions, ok := a.responses[request.Username]
	switch {
	case !ok:
	case request.Type == "password" && request.Password == "richtig":
		return panel.SFTPAuthResult{Server: testServerUUID, User: strings.Split(request.Username, ".")[0], Permissions: permissions}, nil
	case request.Type == "public_key" && a.key != nil && request.PublicKey == strings.TrimSpace(string(ssh.MarshalAuthorizedKey(a.key))):
		return panel.SFTPAuthResult{Server: testServerUUID, User: strings.Split(request.Username, ".")[0], Permissions: permissions}, nil
	}
	return panel.SFTPAuthResult{}, &panel.Error{Status: http.StatusForbidden, Message: "invalid_credentials"}
}

type activityRecorder struct {
	mu      sync.Mutex
	entries []panel.Activity
}

func (a *activityRecorder) Add(entry panel.Activity) {
	a.mu.Lock()
	defer a.mu.Unlock()
	a.entries = append(a.entries, entry)
}

func (a *activityRecorder) events() []string {
	a.mu.Lock()
	defer a.mu.Unlock()
	var list []string
	for _, entry := range a.entries {
		list = append(list, entry.Event+" "+entry.Properties["path"]+entry.Properties["to"])
	}
	return list
}

type fixture struct {
	server   *Server
	address  string
	volume   string
	manager  *server.Manager
	auth     *fakeAuth
	activity *activityRecorder
	hostKey  string
}

func newFixture(t *testing.T, diskMiB int, denylist ...string) *fixture {
	t.Helper()
	dir := t.TempDir()
	for _, sub := range []string{"servers", "volumes", "logs", "install"} {
		if err := os.MkdirAll(filepath.Join(dir, sub), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	manager := server.NewManager(&server.Env{
		Runtime: servertest.NewRuntime(), Reporter: servertest.NewReporter(),
		Logger:     slog.New(slog.DiscardHandler),
		VolumesDir: filepath.Join(dir, "volumes"), LogsDir: filepath.Join(dir, "logs"), InstallDir: filepath.Join(dir, "install"),
		Network: "gsp0", ContainerUID: os.Getuid(), ContainerGID: os.Getgid(), Timezone: "Etc/UTC",
		PidsLimit: 512, TmpfsSizeMB: 100, StopTimeout: time.Second, TermTimeout: time.Second,
	}, filepath.Join(dir, "servers"))
	cfg := server.Config{
		UUID: testServerUUID, Image: "ghcr.io/example/game:latest", Startup: "./start",
		Environment: map[string]string{}, Stop: server.Stop{Type: "signal", Value: "SIGTERM"},
		Limits:       server.Limits{Memory: 512, Disk: diskMiB, IO: 500},
		Allocations:  server.Allocations{Default: server.Allocation{IP: "0.0.0.0", Port: 25565}, Mappings: []server.Allocation{{IP: "0.0.0.0", Port: 25565}}},
		Install:      server.Install{Image: "alpine", Entrypoint: "ash", Script: "true"},
		FileDenylist: denylist,
	}
	if _, err := manager.Put(cfg); err != nil {
		t.Fatal(err)
	}
	instance, _ := manager.Get(testServerUUID)
	if err := os.MkdirAll(instance.VolumePath(), 0o750); err != nil {
		t.Fatal(err)
	}
	auth := &fakeAuth{responses: map[string][]string{
		"spieler.9f1c2b7e": allFilePermissions,
		"leser.9f1c2b7e":   {"file.read", "file.read-content", "file.sftp"},
		"ohne.9f1c2b7e":    {"file.read", "file.read-content"},
	}}
	activity := &activityRecorder{}
	hostKey := filepath.Join(dir, "sftp_host_ed25519")
	s, err := New(Options{HostKeyPath: hostKey, Auth: auth, Servers: manager, Activity: activity})
	if err != nil {
		t.Fatal(err)
	}
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() {
		_ = s.Serve(ctx, listener)
		close(done)
	}()
	t.Cleanup(func() {
		cancel()
		<-done
	})
	return &fixture{server: s, address: listener.Addr().String(), volume: instance.VolumePath(), manager: manager,
		auth: auth, activity: activity, hostKey: hostKey}
}

func (f *fixture) dial(t *testing.T, user string, auth ...ssh.AuthMethod) (*ssh.Client, error) {
	t.Helper()
	return ssh.Dial("tcp", f.address, &ssh.ClientConfig{
		User: user, Auth: auth, HostKeyCallback: ssh.InsecureIgnoreHostKey(), Timeout: 5 * time.Second,
	})
}

func (f *fixture) connect(t *testing.T, user string) *sftp.Client {
	t.Helper()
	conn, err := f.dial(t, user, ssh.Password("richtig"))
	if err != nil {
		t.Fatalf("Anmeldung %s: %v", user, err)
	}
	client, err := sftp.NewClient(conn)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		client.Close()
		conn.Close()
	})
	return client
}

func isPermission(err error) bool {
	var status *sftp.StatusError
	return errors.Is(err, os.ErrPermission) || (errors.As(err, &status) && status.FxCode() == sftp.ErrSSHFxPermissionDenied)
}

func TestAuthentication(t *testing.T) {
	f := newFixture(t, 0)
	if _, err := f.dial(t, "spieler.9f1c2b7e", ssh.Password("falsch")); err == nil {
		t.Fatal("falsches Passwort angenommen")
	}
	if _, err := f.dial(t, "ohne.9f1c2b7e", ssh.Password("richtig")); err == nil {
		t.Fatal("Anmeldung ohne file.sftp angenommen")
	}
	if _, err := f.dial(t, "ohnepunkt", ssh.Password("richtig")); err == nil {
		t.Fatal("Benutzername ohne Server angenommen")
	}
	_, private, _ := ed25519.GenerateKey(rand.Reader)
	signer, err := ssh.NewSignerFromKey(private)
	if err != nil {
		t.Fatal(err)
	}
	f.auth.mu.Lock()
	f.auth.key = signer.PublicKey()
	f.auth.mu.Unlock()
	conn, err := f.dial(t, "spieler.9f1c2b7e", ssh.PublicKeys(signer))
	if err != nil {
		t.Fatalf("Schlüssel: %v", err)
	}
	// Shell und Befehle sind nicht erlaubt, nur SFTP.
	session, err := conn.NewSession()
	if err != nil {
		t.Fatal(err)
	}
	if err := session.Run("id"); err == nil {
		t.Fatal("Befehl ausgeführt")
	}
	session.Close()
	if _, err := conn.Dial("tcp", "127.0.0.1:22"); err == nil {
		t.Fatal("Weiterleitung erlaubt")
	}
	conn.Close()

	f.auth.mu.Lock()
	last := f.auth.requests[len(f.auth.requests)-1]
	f.auth.mu.Unlock()
	if last.Type != "public_key" || last.IP != "127.0.0.1" || last.Username != "spieler.9f1c2b7e" || !strings.HasPrefix(last.PublicKey, "ssh-ed25519 ") {
		t.Fatalf("Anfrage ans Panel: %+v", last)
	}

	// Host-Schlüssel bleibt über Neustarts gleich.
	again, err := New(Options{HostKeyPath: f.hostKey, Auth: f.auth, Servers: f.manager})
	if err != nil || again.HostKeyFingerprint() != f.server.HostKeyFingerprint() || !strings.HasPrefix(again.HostKeyFingerprint(), "SHA256:") {
		t.Fatalf("Host-Schlüssel: %v", err)
	}
	if info, _ := os.Stat(f.hostKey); info.Mode().Perm() != 0o600 {
		t.Fatalf("Rechte Host-Schlüssel %v", info.Mode().Perm())
	}
}

func TestThrottling(t *testing.T) {
	f := newFixture(t, 0)
	for range maxFailuresPerIP {
		_, _ = f.dial(t, "spieler.9f1c2b7e", ssh.Password("falsch"))
	}
	f.auth.mu.Lock()
	before := len(f.auth.requests)
	f.auth.mu.Unlock()
	if _, err := f.dial(t, "spieler.9f1c2b7e", ssh.Password("richtig")); err == nil {
		t.Fatal("Anmeldung trotz Sperre")
	}
	f.auth.mu.Lock()
	after := len(f.auth.requests)
	f.auth.mu.Unlock()
	if after != before {
		t.Fatal("Panel trotz Sperre gefragt")
	}
}

func TestFileOperations(t *testing.T) {
	f := newFixture(t, 0, "*.secret")
	if err := os.WriteFile(filepath.Join(f.volume, "server.properties"), []byte("motd=x\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(f.volume, "key.secret"), []byte("geheim"), 0o644); err != nil {
		t.Fatal(err)
	}
	outside := t.TempDir()
	if err := os.WriteFile(filepath.Join(outside, "host.txt"), []byte("host"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(outside, filepath.Join(f.volume, "escape")); err != nil {
		t.Fatal(err)
	}
	client := f.connect(t, "spieler.9f1c2b7e")

	entries, err := client.ReadDir("/")
	if err != nil || len(entries) != 3 {
		t.Fatalf("Liste: %v %v", entries, err)
	}
	if cwd, err := client.Getwd(); err != nil || cwd != "/" {
		t.Fatalf("Startordner %q %v", cwd, err)
	}

	if err := client.MkdirAll("/plugins/config"); err != nil {
		t.Fatal(err)
	}
	file, err := client.Create("/plugins/config/settings.yml")
	if err != nil {
		t.Fatal(err)
	}
	payload := bytes.Repeat([]byte("abc"), 100_000)
	if _, err := file.Write(payload); err != nil {
		t.Fatal(err)
	}
	if err := file.Close(); err != nil {
		t.Fatal(err)
	}
	written, err := os.ReadFile(filepath.Join(f.volume, "plugins/config/settings.yml"))
	if err != nil || !bytes.Equal(written, payload) {
		t.Fatal("Upload unvollständig")
	}
	reader, err := client.Open("/server.properties")
	if err != nil {
		t.Fatal(err)
	}
	content, _ := io.ReadAll(reader)
	reader.Close()
	if string(content) != "motd=x\n" {
		t.Fatalf("Download %q", content)
	}

	if err := client.Rename("/plugins/config/settings.yml", "/plugins/settings.yml"); err != nil {
		t.Fatal(err)
	}
	if err := client.Chmod("/plugins/settings.yml", 0o600); err != nil {
		t.Fatal(err)
	}
	if info, _ := client.Stat("/plugins/settings.yml"); info.Mode().Perm() != 0o600 {
		t.Fatalf("Rechte %v", info.Mode().Perm())
	}
	if err := client.Truncate("/plugins/settings.yml", 3); err != nil {
		t.Fatal(err)
	}
	mtime := time.Date(2026, 1, 2, 3, 4, 5, 0, time.UTC)
	if err := client.Chtimes("/plugins/settings.yml", mtime, mtime); err != nil {
		t.Fatal(err)
	}
	if info, _ := os.Stat(filepath.Join(f.volume, "plugins/settings.yml")); info.Size() != 3 || !info.ModTime().Equal(mtime) {
		t.Fatalf("Truncate/Chtimes: %d %v", info.Size(), info.ModTime())
	}
	if err := client.Remove("/plugins/settings.yml"); err != nil {
		t.Fatal(err)
	}
	if err := client.RemoveDirectory("/plugins/config"); err != nil {
		t.Fatal(err)
	}

	// Denylist, Symlinks nach außen und Symlinks anlegen
	if _, err := client.Open("/key.secret"); !isPermission(err) {
		t.Fatalf("gesperrte Datei: %v", err)
	}
	if _, err := client.Open("/escape/host.txt"); err == nil {
		t.Fatal("Datei außerhalb lesbar")
	}
	if _, err := client.Create("/escape/neu.txt"); err == nil {
		t.Fatal("Datei außerhalb angelegt")
	}
	if err := client.Symlink("/etc/passwd", "/passwd"); err == nil {
		t.Fatal("Symlink angelegt")
	}
	if _, err := os.Stat(filepath.Join(outside, "neu.txt")); !os.IsNotExist(err) {
		t.Fatal("Datei außerhalb existiert")
	}
	if _, err := client.Stat("/fehlt"); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("fehlende Datei: %v", err)
	}

	events := strings.Join(f.activity.events(), "|")
	for _, want := range []string{"server:sftp.write /plugins/config/settings.yml", "server:sftp.rename /plugins/settings.yml",
		"server:sftp.delete /plugins/settings.yml", "server:sftp.create-directory /plugins"} {
		if !strings.Contains(events, want) {
			t.Errorf("Aktivität %q fehlt in %s", want, events)
		}
	}
}

func TestPermissionsQuotaAndDisconnect(t *testing.T) {
	f := newFixture(t, 1)
	if err := os.WriteFile(filepath.Join(f.volume, "server.properties"), []byte("motd=x\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	reader := f.connect(t, "leser.9f1c2b7e")
	if _, err := reader.ReadDir("/"); err != nil {
		t.Fatal(err)
	}
	if _, err := reader.Create("/neu.txt"); !isPermission(err) {
		t.Fatalf("Schreiben ohne Recht: %v", err)
	}
	if err := reader.Remove("/server.properties"); !isPermission(err) {
		t.Fatalf("Löschen ohne Recht: %v", err)
	}
	if err := reader.Mkdir("/ordner"); !isPermission(err) {
		t.Fatalf("Ordner ohne Recht: %v", err)
	}

	writer := f.connect(t, "spieler.9f1c2b7e")
	file, err := writer.Create("/gross.bin")
	if err != nil {
		t.Fatal(err)
	}
	_, writeErr := file.Write(make([]byte, 2<<20))
	closeErr := file.Close()
	if writeErr == nil && closeErr == nil {
		t.Fatal("Speicherplatz überschritten")
	}
	if info, err := os.Stat(filepath.Join(f.volume, "gross.bin")); err == nil && info.Size() > 1<<20 {
		t.Fatalf("Datei größer als das Limit: %d", info.Size())
	}

	if f.server.Sessions() != 2 {
		t.Fatalf("Sitzungen %d", f.server.Sessions())
	}
	f.server.Disconnect(testServerUUID, []string{"leser"})
	deadline := time.Now().Add(5 * time.Second)
	for f.server.Sessions() != 1 && time.Now().Before(deadline) {
		time.Sleep(10 * time.Millisecond)
	}
	if _, err := reader.ReadDir("/"); err == nil {
		t.Fatal("getrennte Sitzung arbeitet weiter")
	}
	if _, err := writer.ReadDir("/"); err != nil {
		t.Fatalf("andere Sitzung getrennt: %v", err)
	}
	f.server.Disconnect(testServerUUID, nil)
	for f.server.Sessions() != 0 && time.Now().Before(deadline) {
		time.Sleep(10 * time.Millisecond)
	}
	if f.server.Sessions() != 0 {
		t.Fatal("Sitzungen nicht getrennt")
	}
}
