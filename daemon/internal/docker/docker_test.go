package docker

import (
	"context"
	"os"
	"path/filepath"
	"testing"
)

func TestStatusWithoutEngine(t *testing.T) {
	c, err := New(filepath.Join(t.TempDir(), "docker.sock"))
	if err != nil {
		t.Fatal(err)
	}
	defer c.Close()
	if _, err := c.Status(context.Background()); err == nil {
		t.Error("Fehler ohne Docker erwartet")
	}
}

// Läuft nur, wenn auf dem Testsystem eine Docker-Engine erreichbar ist.
func TestStatusWithEngine(t *testing.T) {
	const socket = "/var/run/docker.sock"
	if _, err := os.Stat(socket); err != nil {
		t.Skip("keine Docker-Engine")
	}
	c, err := New(socket)
	if err != nil {
		t.Fatal(err)
	}
	defer c.Close()
	status, err := c.Status(context.Background())
	if err != nil {
		t.Fatalf("Status: %v", err)
	}
	if !status.Running || status.Version == "" || status.ContainersRunning > status.ContainersTotal {
		t.Errorf("Status = %+v", status)
	}
}
