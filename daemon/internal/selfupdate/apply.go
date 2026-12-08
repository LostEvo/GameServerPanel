package selfupdate

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"
)

// ApplyOptions für "gsp-daemon apply-update" (läuft als root im Dienst gsp-daemon-update.service).
type ApplyOptions struct {
	Dir        string
	ConfigPath string
	// BinaryPath ist die installierte Binary, z. B. /usr/local/bin/gsp-daemon
	BinaryPath string
	// UnitPath ist die installierte Unit, z. B. /etc/systemd/system/gsp-daemon.service
	UnitPath string
	// Service ist der Name des Dienstes (gsp-daemon)
	Service string
	// Run führt einen Befehl aus und liefert Ausgabe und Fehler (für Tests austauschbar).
	Run func(ctx context.Context, name string, args ...string) (string, error)
	// Settle ist die Wartezeit nach dem Neustart, bevor geprüft wird, ob der Dienst läuft.
	Settle time.Duration
	Now    func() time.Time
}

func (o ApplyOptions) now() time.Time {
	if o.Now != nil {
		return o.Now()
	}
	return time.Now()
}

func (o ApplyOptions) run(ctx context.Context, name string, args ...string) (string, error) {
	if o.Run != nil {
		return o.Run(ctx, name, args...)
	}
	command := exec.CommandContext(ctx, name, args...)
	var output bytes.Buffer
	command.Stdout = &output
	command.Stderr = &output
	err := command.Run()
	return output.String(), err
}

// Apply installiert ein vorbereitetes Update. Ohne vorbereitetes Update passiert nichts.
func Apply(ctx context.Context, o ApplyOptions) error {
	// Zuerst die Auslöser-Datei entfernen, damit gsp-daemon-update.path nicht erneut startet.
	if err := os.Remove(filepath.Join(o.Dir, readyFile)); err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	data, err := os.ReadFile(filepath.Join(o.Dir, pendingFile))
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	var next pending
	if err := json.Unmarshal(data, &next); err != nil || !versionPattern.MatchString(next.Version) {
		return o.fail(next.Version, "Vorbereitetes Update ist beschädigt.")
	}
	defer func() {
		for _, name := range []string{pendingFile, binaryFile, serviceFile} {
			_ = os.Remove(filepath.Join(o.Dir, name))
		}
	}()
	_ = writeStatus(o.Dir, Status{State: StateApplying, Version: next.Version, Message: "Installiere die neue Version …", At: o.now()})

	staged := filepath.Join(o.Dir, binaryFile)
	if sum, err := fileSHA256(staged); err != nil || sum != next.BinarySHA256 {
		return o.fail(next.Version, "Die vorbereitete Binary wurde verändert oder fehlt.")
	}
	stagedUnit := filepath.Join(o.Dir, serviceFile)
	withUnit := next.ServiceSHA256 != ""
	if withUnit {
		if sum, err := fileSHA256(stagedUnit); err != nil || sum != next.ServiceSHA256 {
			return o.fail(next.Version, "Die vorbereitete systemd-Unit wurde verändert oder fehlt.")
		}
	}
	if output, err := o.run(ctx, staged, "-config", o.ConfigPath, "check-config"); err != nil {
		return o.fail(next.Version, "Die neue Version lehnt die Konfiguration ab: "+lastLine(output, err))
	}

	backupBinary := filepath.Join(o.Dir, "gsp-daemon.old")
	if err := copyFile(o.BinaryPath, backupBinary, 0o755); err != nil {
		return o.fail(next.Version, "Alte Binary nicht gesichert: "+err.Error())
	}
	backupUnit := filepath.Join(o.Dir, "gsp-daemon.service.old")
	unitChanged := false
	if withUnit {
		current, _ := os.ReadFile(o.UnitPath)
		wanted, err := os.ReadFile(stagedUnit)
		if err != nil {
			return o.fail(next.Version, err.Error())
		}
		if !bytes.Equal(current, wanted) {
			if len(current) > 0 {
				if err := writeFileAtomic(backupUnit, current, 0o644); err != nil {
					return o.fail(next.Version, "Alte Unit nicht gesichert: "+err.Error())
				}
			}
			unitChanged = true
		}
	}

	if err := copyFile(staged, o.BinaryPath, 0o755); err != nil {
		return o.fail(next.Version, "Binary nicht installiert: "+err.Error())
	}
	if unitChanged {
		if err := copyFile(stagedUnit, o.UnitPath, 0o644); err != nil {
			o.rollback(ctx, backupBinary, "", false)
			return o.fail(next.Version, "systemd-Unit nicht installiert: "+err.Error())
		}
	}
	if err := o.restart(ctx, unitChanged); err != nil {
		o.rollback(ctx, backupBinary, backupUnit, unitChanged)
		return o.fail(next.Version, "Die neue Version startet nicht ("+err.Error()+"); die alte Version läuft wieder.")
	}
	return writeStatus(o.Dir, Status{State: StateSucceeded, Version: next.Version, Message: "Update installiert.", At: o.now()})
}

func (o ApplyOptions) restart(ctx context.Context, reload bool) error {
	if reload {
		if output, err := o.run(ctx, "systemctl", "daemon-reload"); err != nil {
			return errors.New(lastLine(output, err))
		}
	}
	if output, err := o.run(ctx, "systemctl", "restart", o.Service); err != nil {
		return errors.New(lastLine(output, err))
	}
	if o.Settle > 0 {
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(o.Settle):
		}
	}
	if _, err := o.run(ctx, "systemctl", "is-active", "--quiet", o.Service); err != nil {
		return errors.New("Dienst läuft nicht")
	}
	return nil
}

func (o ApplyOptions) rollback(ctx context.Context, backupBinary, backupUnit string, unitChanged bool) {
	_ = copyFile(backupBinary, o.BinaryPath, 0o755)
	if unitChanged && backupUnit != "" {
		_ = copyFile(backupUnit, o.UnitPath, 0o644)
	}
	_ = o.restart(ctx, unitChanged)
}

func (o ApplyOptions) fail(version, message string) error {
	_ = writeStatus(o.Dir, Status{State: StateFailed, Version: version, Message: message, At: o.now()})
	return errors.New(message)
}

func lastLine(output string, err error) string {
	lines := strings.Split(strings.TrimSpace(output), "\n")
	if last := strings.TrimSpace(lines[len(lines)-1]); last != "" {
		return last
	}
	return fmt.Sprint(err)
}
