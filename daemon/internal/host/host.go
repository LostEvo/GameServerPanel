// Package host liest Kennzahlen des Hosts aus /proc und dem Dateisystem.
package host

import (
	"bufio"
	"bytes"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"

	"golang.org/x/sys/unix"
)

// Host kapselt den Zugriff auf das System; Pfade und Systemaufrufe sind für Tests austauschbar.
type Host struct {
	ProcDir       string
	OSReleasePath string
	// Statfs liefert Gesamt- und belegten Speicher des Dateisystems, auf dem path liegt.
	Statfs func(path string) (total, used uint64, err error)
	// Kernel liefert die Kernel-Version (uname -r).
	Kernel func() (string, error)
	// Threads ist die Zahl der logischen CPUs.
	Threads func() int
	// Architecture ist die CPU-Architektur im Go-Format (amd64, arm64).
	Architecture string
}

// Default liest das echte System.
func Default() *Host {
	return &Host{
		ProcDir:       "/proc",
		OSReleasePath: "/etc/os-release",
		Statfs:        statfs,
		Kernel:        kernel,
		Threads:       runtime.NumCPU,
		Architecture:  runtime.GOARCH,
	}
}

// CPUTimes sind die summierten Jiffies aller Kerne seit dem Start.
type CPUTimes struct {
	Total uint64
	Idle  uint64
}

// CPUTimes liest die erste Zeile von /proc/stat. Idle enthält iowait.
func (h *Host) CPUTimes() (CPUTimes, error) {
	data, err := os.ReadFile(filepath.Join(h.ProcDir, "stat"))
	if err != nil {
		return CPUTimes{}, err
	}
	line, _, _ := bytes.Cut(data, []byte("\n"))
	fields := strings.Fields(string(line))
	if len(fields) < 5 || fields[0] != "cpu" {
		return CPUTimes{}, errors.New("/proc/stat: unerwartetes Format")
	}
	var times CPUTimes
	// user nice system idle iowait irq softirq steal; guest-Werte sind in user bereits enthalten.
	for index, field := range fields[1:] {
		if index >= 8 {
			break
		}
		value, err := strconv.ParseUint(field, 10, 64)
		if err != nil {
			return CPUTimes{}, fmt.Errorf("/proc/stat: %w", err)
		}
		times.Total += value
		if index == 3 || index == 4 {
			times.Idle += value
		}
	}
	return times, nil
}

// Memory liefert Gesamt- und belegten Arbeitsspeicher in Byte (belegt = MemTotal − MemAvailable).
func (h *Host) Memory() (total, used uint64, err error) {
	file, err := os.Open(filepath.Join(h.ProcDir, "meminfo"))
	if err != nil {
		return 0, 0, err
	}
	defer file.Close()
	var available uint64
	var haveTotal, haveAvailable bool
	scanner := bufio.NewScanner(file)
	for scanner.Scan() {
		key, rest, ok := strings.Cut(scanner.Text(), ":")
		if !ok {
			continue
		}
		fields := strings.Fields(rest)
		if len(fields) == 0 {
			continue
		}
		value, parseErr := strconv.ParseUint(fields[0], 10, 64)
		if parseErr != nil {
			continue
		}
		switch key {
		case "MemTotal":
			total, haveTotal = value*1024, true
		case "MemAvailable":
			available, haveAvailable = value*1024, true
		}
	}
	if err := scanner.Err(); err != nil {
		return 0, 0, err
	}
	if !haveTotal || !haveAvailable {
		return 0, 0, errors.New("/proc/meminfo: MemTotal oder MemAvailable fehlt")
	}
	if available > total {
		available = total
	}
	return total, total - available, nil
}

// virtualInterfaces werden beim Netzwerkverkehr nicht mitgezählt: Ihr Verkehr läuft ohnehin über die
// physische Schnittstelle (Docker-Bridges, veth-Paare, Tunnel) und würde sonst doppelt erscheinen.
var virtualInterfaces = []string{"lo", "veth", "docker", "br-", "virbr", "vnet", "tun", "tap", "wg", "tailscale", "zt", "cni", "flannel", "cali", "kube"}

// NetCounters summiert empfangene und gesendete Byte aller physischen Schnittstellen seit dem Start.
func (h *Host) NetCounters() (rx, tx uint64, err error) {
	file, err := os.Open(filepath.Join(h.ProcDir, "net", "dev"))
	if err != nil {
		return 0, 0, err
	}
	defer file.Close()
	scanner := bufio.NewScanner(file)
	for scanner.Scan() {
		name, rest, ok := strings.Cut(scanner.Text(), ":")
		if !ok {
			continue
		}
		name = strings.TrimSpace(name)
		if isVirtual(name) {
			continue
		}
		fields := strings.Fields(rest)
		if len(fields) < 9 {
			continue
		}
		received, errRx := strconv.ParseUint(fields[0], 10, 64)
		sent, errTx := strconv.ParseUint(fields[8], 10, 64)
		if errRx != nil || errTx != nil {
			continue
		}
		rx += received
		tx += sent
	}
	return rx, tx, scanner.Err()
}

func isVirtual(name string) bool {
	for _, prefix := range virtualInterfaces {
		if strings.HasPrefix(name, prefix) {
			return true
		}
	}
	return false
}

// UptimeSeconds liest /proc/uptime.
func (h *Host) UptimeSeconds() (float64, error) {
	data, err := os.ReadFile(filepath.Join(h.ProcDir, "uptime"))
	if err != nil {
		return 0, err
	}
	fields := strings.Fields(string(data))
	if len(fields) == 0 {
		return 0, errors.New("/proc/uptime: leer")
	}
	return strconv.ParseFloat(fields[0], 64)
}

// CPUModel liefert den Prozessornamen aus /proc/cpuinfo (leer, falls unbekannt).
func (h *Host) CPUModel() string {
	data, err := os.ReadFile(filepath.Join(h.ProcDir, "cpuinfo"))
	if err != nil {
		return ""
	}
	for line := range strings.Lines(string(data)) {
		key, value, ok := strings.Cut(line, ":")
		if ok && strings.TrimSpace(key) == "model name" {
			return strings.TrimSpace(value)
		}
	}
	return ""
}

// OSName liefert PRETTY_NAME aus /etc/os-release, sonst „Linux“.
func (h *Host) OSName() string {
	data, err := os.ReadFile(h.OSReleasePath)
	if err != nil {
		return "Linux"
	}
	for line := range strings.Lines(string(data)) {
		value, ok := strings.CutPrefix(strings.TrimSpace(line), "PRETTY_NAME=")
		if ok {
			if unquoted, err := strconv.Unquote(value); err == nil {
				return unquoted
			}
			return strings.Trim(value, `"'`)
		}
	}
	return "Linux"
}

func statfs(path string) (total, used uint64, err error) {
	var stat unix.Statfs_t
	if err := unix.Statfs(path, &stat); err != nil {
		return 0, 0, err
	}
	blockSize := uint64(stat.Bsize)
	total = stat.Blocks * blockSize
	used = (stat.Blocks - stat.Bfree) * blockSize
	return total, used, nil
}

func kernel() (string, error) {
	var name unix.Utsname
	if err := unix.Uname(&name); err != nil {
		return "", err
	}
	return unix.ByteSliceToString(name.Release[:]), nil
}
