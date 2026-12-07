package docker

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/netip"
	"strconv"
	"strings"
	"time"

	cerrdefs "github.com/containerd/errdefs"
	"github.com/moby/moby/api/types/container"
	"github.com/moby/moby/api/types/mount"
	"github.com/moby/moby/api/types/network"
	"github.com/moby/moby/client"

	"github.com/lostevo/gameserverpanel/daemon/internal/server"
)

// Runtime setzt server.Runtime mit der Docker-Engine um.
type Runtime struct {
	api *client.Client
}

// Runtime liefert die Container-Steuerung über denselben Client.
func (c *Client) Runtime() *Runtime {
	return &Runtime{api: c.api}
}

var _ server.Runtime = (*Runtime)(nil)

// PullImage lädt das Image. Scheitert das (Registry nicht erreichbar), genügt ein lokal vorhandenes Image.
func (r *Runtime) PullImage(ctx context.Context, image string, progress func(string)) error {
	pullErr := r.pull(ctx, image, progress)
	if pullErr == nil {
		return nil
	}
	if _, err := r.api.ImageInspect(ctx, image); err == nil {
		progress(fmt.Sprintf("Image konnte nicht aktualisiert werden (%v), verwende die lokale Kopie.", pullErr))
		return nil
	}
	return pullErr
}

func (r *Runtime) pull(ctx context.Context, image string, progress func(string)) error {
	response, err := r.api.ImagePull(ctx, image, client.ImagePullOptions{})
	if err != nil {
		return err
	}
	defer response.Close()
	for message, err := range response.JSONMessages(ctx) {
		if err != nil {
			return err
		}
		if message.Error != nil {
			return errors.New(message.Error.Message)
		}
		// Nur Gesamtmeldungen, nicht den Fortschritt jeder Schicht
		if message.ID == "" && message.Status != "" {
			progress(message.Status)
		}
	}
	return nil
}

// EnsureNetwork legt das Bridge-Netz an, falls es fehlt, und liefert seine IPv4-Gateway-Adresse.
func (r *Runtime) EnsureNetwork(ctx context.Context, name string) (string, error) {
	result, err := r.api.NetworkInspect(ctx, name, client.NetworkInspectOptions{})
	if cerrdefs.IsNotFound(err) {
		if _, createErr := r.api.NetworkCreate(ctx, name, client.NetworkCreateOptions{
			Driver: "bridge",
			Labels: map[string]string{"gsp.network": "true"},
		}); createErr != nil && !cerrdefs.IsConflict(createErr) {
			return "", fmt.Errorf("Netz %s nicht angelegt: %w", name, createErr)
		}
		result, err = r.api.NetworkInspect(ctx, name, client.NetworkInspectOptions{})
	}
	if err != nil {
		return "", err
	}
	for _, ipam := range result.Network.IPAM.Config {
		if ipam.Gateway.Is4() {
			return ipam.Gateway.String(), nil
		}
	}
	return "", nil
}

// CreateContainer legt den Container an und entfernt vorher einen alten mit gleichem Namen.
func (r *Runtime) CreateContainer(ctx context.Context, spec server.ContainerSpec) error {
	if err := r.RemoveContainer(ctx, spec.Name); err != nil {
		return err
	}
	exposed, bindings, err := portConfig(spec.Ports)
	if err != nil {
		return err
	}
	mounts := make([]mount.Mount, 0, len(spec.Mounts))
	for _, m := range spec.Mounts {
		mounts = append(mounts, mount.Mount{Type: mount.TypeBind, Source: m.Source, Target: m.Target, ReadOnly: m.ReadOnly})
	}
	var securityOpt []string
	if spec.NoNewPrivileges {
		securityOpt = append(securityOpt, "no-new-privileges")
	}
	oomKillDisable := spec.OOMKillDisable
	pids := spec.PidsLimit
	config := &container.Config{
		Hostname:     spec.Hostname,
		User:         spec.User,
		AttachStdin:  true,
		AttachStdout: true,
		AttachStderr: true,
		OpenStdin:    true,
		Tty:          true,
		ExposedPorts: exposed,
		Env:          spec.Env,
		Cmd:          spec.Cmd,
		Entrypoint:   spec.Entrypoint,
		Image:        spec.Image,
		Labels:       spec.Labels,
	}
	hostConfig := &container.HostConfig{
		LogConfig:      container.LogConfig{Type: "json-file", Config: map[string]string{"max-size": "5m", "max-file": "1"}},
		NetworkMode:    container.NetworkMode(spec.Network),
		PortBindings:   bindings,
		CapDrop:        spec.CapDrop,
		ReadonlyRootfs: spec.ReadOnlyRootfs,
		SecurityOpt:    securityOpt,
		Tmpfs:          spec.Tmpfs,
		Mounts:         mounts,
		Resources: container.Resources{
			Memory:         spec.MemoryBytes,
			MemorySwap:     spec.MemorySwapBytes,
			NanoCPUs:       spec.NanoCPUs,
			CpusetCpus:     spec.CpusetCpus,
			BlkioWeight:    spec.BlkioWeight,
			OomKillDisable: &oomKillDisable,
			PidsLimit:      &pids,
		},
	}
	if spec.MemoryBytes == 0 {
		// Ohne Speicherlimit verweigert Docker das Abschalten des OOM-Killers
		disabled := false
		hostConfig.OomKillDisable = &disabled
	}
	_, err = r.api.ContainerCreate(ctx, client.ContainerCreateOptions{
		Config:     config,
		HostConfig: hostConfig,
		Name:       spec.Name,
	})
	return err
}

// portConfig gibt jede Allocation für TCP und UDP frei, im Container unter derselben Portnummer.
func portConfig(allocations []server.Allocation) (network.PortSet, network.PortMap, error) {
	exposed := network.PortSet{}
	bindings := network.PortMap{}
	for _, allocation := range allocations {
		hostIP, err := netip.ParseAddr(allocation.IP)
		if err != nil {
			return nil, nil, fmt.Errorf("ungültige IP %q: %w", allocation.IP, err)
		}
		for _, protocol := range []string{"tcp", "udp"} {
			port, err := network.ParsePort(strconv.Itoa(allocation.Port) + "/" + protocol)
			if err != nil {
				return nil, nil, err
			}
			exposed[port] = struct{}{}
			bindings[port] = append(bindings[port], network.PortBinding{HostIP: hostIP, HostPort: strconv.Itoa(allocation.Port)})
		}
	}
	return exposed, bindings, nil
}

type attachment struct {
	response client.HijackedResponse
}

func (a *attachment) Read(p []byte) (int, error)  { return a.response.Reader.Read(p) }
func (a *attachment) Write(p []byte) (int, error) { return a.response.Conn.Write(p) }
func (a *attachment) Close() error {
	a.response.Close()
	return nil
}

// AttachContainer verbindet Ein- und Ausgabe (TTY, daher ein ungemischter Datenstrom).
func (r *Runtime) AttachContainer(ctx context.Context, name string) (server.Attachment, error) {
	result, err := r.api.ContainerAttach(ctx, name, client.ContainerAttachOptions{
		Stream: true,
		Stdin:  true,
		Stdout: true,
		Stderr: true,
	})
	if err != nil {
		return nil, err
	}
	return &attachment{response: result.HijackedResponse}, nil
}

// StartContainer startet einen angelegten Container.
func (r *Runtime) StartContainer(ctx context.Context, name string) error {
	_, err := r.api.ContainerStart(ctx, name, client.ContainerStartOptions{})
	return err
}

// WaitContainer wartet auf das Ende des Containers und liest danach, ob der OOM-Killer zuschlug.
func (r *Runtime) WaitContainer(ctx context.Context, name string) (int, bool, error) {
	wait := r.api.ContainerWait(ctx, name, client.ContainerWaitOptions{Condition: container.WaitConditionNotRunning})
	var exitCode int
	select {
	case result := <-wait.Result:
		exitCode = int(result.StatusCode)
		if result.Error != nil && result.Error.Message != "" {
			return exitCode, false, errors.New(result.Error.Message)
		}
	case err := <-wait.Error:
		return -1, false, err
	}
	inspectCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	state, err := r.InspectContainer(inspectCtx, name)
	if err != nil {
		return exitCode, false, nil
	}
	return exitCode, state.OOMKilled, nil
}

// SignalContainer schickt ein Signal (SIGINT, SIGTERM, SIGKILL …) an den Hauptprozess.
func (r *Runtime) SignalContainer(ctx context.Context, name, signal string) error {
	_, err := r.api.ContainerKill(ctx, name, client.ContainerKillOptions{Signal: strings.TrimPrefix(signal, "SIG")})
	if err != nil && (cerrdefs.IsNotFound(err) || cerrdefs.IsConflict(err)) {
		// Container fehlt oder läuft nicht mehr: das Ziel ist erreicht
		return nil
	}
	return err
}

// RemoveContainer entfernt den Container, auch wenn er läuft. Fehlt er, ist das kein Fehler.
func (r *Runtime) RemoveContainer(ctx context.Context, name string) error {
	_, err := r.api.ContainerRemove(ctx, name, client.ContainerRemoveOptions{Force: true})
	if err != nil && !cerrdefs.IsNotFound(err) {
		return err
	}
	return nil
}

// InspectContainer liefert den Zustand; ein fehlender Container ist kein Fehler (Exists = false).
func (r *Runtime) InspectContainer(ctx context.Context, name string) (server.ContainerState, error) {
	result, err := r.api.ContainerInspect(ctx, name, client.ContainerInspectOptions{})
	if cerrdefs.IsNotFound(err) {
		return server.ContainerState{}, nil
	}
	if err != nil {
		return server.ContainerState{}, err
	}
	state := result.Container.State
	if state == nil {
		return server.ContainerState{Exists: true}, nil
	}
	containerState := server.ContainerState{
		Exists:    true,
		Running:   state.Running,
		ExitCode:  state.ExitCode,
		OOMKilled: state.OOMKilled,
	}
	if startedAt, err := time.Parse(time.RFC3339Nano, state.StartedAt); err == nil && state.Running {
		containerState.StartedAt = startedAt
	}
	return containerState, nil
}

// StreamStats liest den Stats-Stream von Docker (ein Wert pro Sekunde), bis ctx endet oder der
// Container stoppt.
func (r *Runtime) StreamStats(ctx context.Context, name string, fn func(server.ContainerStats)) error {
	result, err := r.api.ContainerStats(ctx, name, client.ContainerStatsOptions{Stream: true})
	if err != nil {
		return err
	}
	defer result.Body.Close()
	decoder := json.NewDecoder(result.Body)
	for {
		var response container.StatsResponse
		if err := decoder.Decode(&response); err != nil {
			if errors.Is(err, io.EOF) || ctx.Err() != nil {
				return nil
			}
			return err
		}
		// Ein gestoppter Container liefert Nullwerte ohne Zeitstempel.
		if response.Read.IsZero() {
			continue
		}
		fn(convertStats(response))
	}
}

// convertStats rechnet wie "docker stats": CPU relativ zur Systemzeit mal Zahl der Kerne, Arbeitsspeicher
// ohne inaktiven Seitencache.
func convertStats(response container.StatsResponse) server.ContainerStats {
	stats := server.ContainerStats{MemoryLimit: response.MemoryStats.Limit}
	cpu, pre := response.CPUStats, response.PreCPUStats
	if pre.SystemUsage > 0 && cpu.SystemUsage > pre.SystemUsage && cpu.CPUUsage.TotalUsage >= pre.CPUUsage.TotalUsage {
		online := float64(cpu.OnlineCPUs)
		if online == 0 {
			online = float64(len(cpu.CPUUsage.PercpuUsage))
		}
		cpuDelta := float64(cpu.CPUUsage.TotalUsage - pre.CPUUsage.TotalUsage)
		systemDelta := float64(cpu.SystemUsage - pre.SystemUsage)
		stats.CPU = cpuDelta / systemDelta * online * 100
	}
	memory := response.MemoryStats.Usage
	inactive, ok := response.MemoryStats.Stats["inactive_file"]
	if !ok {
		inactive = response.MemoryStats.Stats["total_inactive_file"]
	}
	if inactive < memory {
		memory -= inactive
	}
	stats.Memory = memory
	for _, network := range response.Networks {
		stats.NetRx += network.RxBytes
		stats.NetTx += network.TxBytes
	}
	return stats
}
