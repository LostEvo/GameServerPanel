package metrics

import (
	"context"
	"fmt"
	"log/slog"
	"math"
	"time"

	"github.com/lostevo/gameserverpanel/daemon/internal/host"
)

type reading struct {
	cpu    host.CPUTimes
	rx, tx uint64
}

// Collector misst die Node und schreibt Minutenwerte in einen Buffer.
type Collector struct {
	host     *host.Host
	diskPath string
	buffer   *Buffer
	logger   *slog.Logger
	previous *reading
}

// NewCollector misst den Speicherplatz des Dateisystems, auf dem diskPath liegt (das Datenverzeichnis).
func NewCollector(h *host.Host, diskPath string, buffer *Buffer, logger *slog.Logger) *Collector {
	return &Collector{host: h, diskPath: diskPath, buffer: buffer, logger: logger}
}

func (c *Collector) read() (reading, error) {
	cpu, err := c.host.CPUTimes()
	if err != nil {
		return reading{}, err
	}
	rx, tx, err := c.host.NetCounters()
	if err != nil {
		return reading{}, err
	}
	return reading{cpu: cpu, rx: rx, tx: tx}, nil
}

// Prime nimmt die Ausgangswerte für CPU und Netzwerk auf; die erste Messung danach bildet die Differenz.
func (c *Collector) Prime() error {
	current, err := c.read()
	if err != nil {
		return err
	}
	c.previous = &current
	return nil
}

// Collect misst einmal und legt das Ergebnis mit dem Zeitstempel at (auf die Minute gekürzt) ab.
func (c *Collector) Collect(at time.Time) (Sample, error) {
	current, err := c.read()
	if err != nil {
		return Sample{}, err
	}
	previous := c.previous
	c.previous = &current
	if previous == nil {
		return Sample{}, fmt.Errorf("keine Ausgangswerte: Prime fehlt")
	}
	memTotal, memUsed, err := c.host.Memory()
	if err != nil {
		return Sample{}, err
	}
	diskTotal, diskUsed, err := c.host.Statfs(c.diskPath)
	if err != nil {
		return Sample{}, err
	}
	sample := Sample{
		TS:        at.UTC().Truncate(Interval),
		CPU:       cpuPercent(previous.cpu, current.cpu),
		MemUsed:   memUsed,
		MemTotal:  memTotal,
		DiskUsed:  diskUsed,
		DiskTotal: diskTotal,
		NetRx:     counterDelta(previous.rx, current.rx),
		NetTx:     counterDelta(previous.tx, current.tx),
	}
	c.buffer.Add(sample)
	return sample, nil
}

// Run misst zu jeder vollen Minute, bis ctx endet. Fehler einzelner Messungen werden protokolliert.
func (c *Collector) Run(ctx context.Context) {
	if err := c.Prime(); err != nil {
		c.logger.Error("Messung nicht möglich", "error", err)
	}
	for {
		now := time.Now()
		next := now.Truncate(Interval).Add(Interval)
		timer := time.NewTimer(next.Sub(now))
		select {
		case <-ctx.Done():
			timer.Stop()
			return
		case tick := <-timer.C:
			if c.previous == nil {
				if err := c.Prime(); err != nil {
					c.logger.Error("Messung nicht möglich", "error", err)
				}
				continue
			}
			sample, err := c.Collect(tick)
			if err != nil {
				c.logger.Error("Messung fehlgeschlagen", "error", err)
				continue
			}
			c.logger.Debug("Messung", "cpu", sample.CPU, "memUsed", sample.MemUsed, "netRx", sample.NetRx, "netTx", sample.NetTx)
		}
	}
}

func cpuPercent(previous, current host.CPUTimes) float64 {
	if current.Total <= previous.Total || current.Idle < previous.Idle {
		return 0
	}
	total := float64(current.Total - previous.Total)
	idle := float64(current.Idle - previous.Idle)
	percent := (total - idle) / total * 100
	return math.Round(math.Min(100, math.Max(0, percent))*100) / 100
}

// counterDelta liefert die Differenz; nach einem Zählerüberlauf oder Neustart einer Schnittstelle 0.
func counterDelta(previous, current uint64) uint64 {
	if current < previous {
		return 0
	}
	return current - previous
}
