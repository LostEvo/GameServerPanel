package host

import (
	"os"
	"runtime"
	"testing"
)

func fixture() *Host {
	return &Host{
		ProcDir:       "testdata/proc",
		OSReleasePath: "testdata/etc/os-release",
		Statfs:        func(string) (uint64, uint64, error) { return 1000, 250, nil },
		Kernel:        func() (string, error) { return "6.8.0-49-generic", nil },
		Threads:       func() int { return 8 },
	}
}

func TestCPUTimes(t *testing.T) {
	times, err := fixture().CPUTimes()
	if err != nil {
		t.Fatal(err)
	}
	if times.Total != 95000 || times.Idle != 81000 {
		t.Errorf("CPUTimes = %+v", times)
	}
}

func TestMemory(t *testing.T) {
	total, used, err := fixture().Memory()
	if err != nil {
		t.Fatal(err)
	}
	if total != 65808540*1024 || used != (65808540-47000000)*1024 {
		t.Errorf("Memory = %d %d", total, used)
	}
}

func TestNetCountersSkipsVirtualInterfaces(t *testing.T) {
	rx, tx, err := fixture().NetCounters()
	if err != nil {
		t.Fatal(err)
	}
	if rx != 1_500_000 || tx != 500_000 {
		t.Errorf("NetCounters = %d %d", rx, tx)
	}
}

func TestInfoFields(t *testing.T) {
	h := fixture()
	if got := h.CPUModel(); got != "Intel(R) Core(TM) i7-6700 CPU @ 3.40GHz" {
		t.Errorf("CPUModel = %q", got)
	}
	if got := h.OSName(); got != "Ubuntu 24.04.1 LTS" {
		t.Errorf("OSName = %q", got)
	}
	if uptime, err := h.UptimeSeconds(); err != nil || uptime != 1234567.89 {
		t.Errorf("UptimeSeconds = %v %v", uptime, err)
	}
}

func TestMissingFilesFallBack(t *testing.T) {
	h := &Host{ProcDir: t.TempDir(), OSReleasePath: "/nicht/vorhanden"}
	if h.OSName() != "Linux" || h.CPUModel() != "" {
		t.Error("Fallbacks erwartet")
	}
	if _, _, err := h.Memory(); err == nil {
		t.Error("Fehler erwartet")
	}
}

// Prüft die echten Systemaufrufe, soweit das Testsystem Linux ist.
func TestDefaultReadsRealSystem(t *testing.T) {
	if runtime.GOOS != "linux" {
		t.Skip("nur unter Linux")
	}
	h := Default()
	if _, err := h.CPUTimes(); err != nil {
		t.Errorf("CPUTimes: %v", err)
	}
	if total, used, err := h.Memory(); err != nil || total == 0 || used > total {
		t.Errorf("Memory: %d %d %v", total, used, err)
	}
	if total, used, err := h.Statfs(os.TempDir()); err != nil || total == 0 || used > total {
		t.Errorf("Statfs: %d %d %v", total, used, err)
	}
	if release, err := h.Kernel(); err != nil || release == "" {
		t.Errorf("Kernel: %q %v", release, err)
	}
}
