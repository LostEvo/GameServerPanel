// Package docker verbindet den Daemon mit der Docker-Engine der Node.
package docker

import (
	"context"
	"fmt"
	"time"

	"github.com/moby/moby/client"
)

// Status ist der Zustand der Docker-Engine für GET /api/system.
type Status struct {
	Version           string `json:"version"`
	Running           bool   `json:"running"`
	ContainersRunning int    `json:"containersRunning"`
	ContainersTotal   int    `json:"containersTotal"`
}

// Client spricht über den Unix-Socket mit Docker und handelt die API-Version aus.
type Client struct {
	api *client.Client
}

// New erzeugt einen Client; die Verbindung wird erst bei der ersten Anfrage aufgebaut.
func New(socket string) (*Client, error) {
	api, err := client.New(client.WithHost("unix://"+socket), client.WithAPIVersionNegotiation())
	if err != nil {
		return nil, fmt.Errorf("Docker-Client: %w", err)
	}
	return &Client{api: api}, nil
}

// Status fragt die Engine ab. Ist sie nicht erreichbar, ist Running false und der Fehler gesetzt.
func (c *Client) Status(ctx context.Context) (Status, error) {
	ctx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	result, err := c.api.Info(ctx, client.InfoOptions{})
	if err != nil {
		return Status{}, err
	}
	return Status{
		Version:           result.Info.ServerVersion,
		Running:           true,
		ContainersRunning: result.Info.ContainersRunning,
		ContainersTotal:   result.Info.Containers,
	}, nil
}

// Close beendet die Verbindung.
func (c *Client) Close() error {
	return c.api.Close()
}
