# Updates

Panel und Daemons lassen sich mit einem Skript oder per Klick unter **Admin → Updates** aktualisieren.
Das Skript `deploy/update.sh` läuft auf dem Panel-Host. Es aktualisiert Panel, Worker und Datenbank und
stellt den Nodes die passende Daemon-Version bereit. Die Nodes holen sich diese Version selbst,
automatisch oder per Klick.

```text
Admin → Updates ──► deploy/update/inbox ──► gsp-update.path ──► deploy/update.sh
                                                                   │  Datenbank sichern
                                                                   │  git pull bzw. neues Release
                                                                   │  docker compose up (Migrationen)
                                                                   ▼
Node-Daemon ◄── POST /api/update ── Panel/Worker ◄── deploy/update/daemon (Binaries + manifest.json)
   │ lädt die Binary über /api/remote/daemon/files/…, prüft SHA-256 und Version
   ▼
gsp-daemon-update.path ──► gsp-daemon apply-update (root): Binary tauschen, neu starten, bei Fehler Rollback
```

## Einmalig einrichten

### 1. Panel-Host

Im Repository-Ordner (z. B. `/opt/gsp`):

```bash
sudo ./deploy/update.sh install
```

Das richtet ein:

- `gsp-update.path` und `gsp-update.service`: führen Aufträge aus dem Panel aus.
- `gsp-update-check.timer`: sucht einmal täglich nach Updates.
- `deploy/update/`: Austauschordner mit Panel und Worker. Er ist in `deploy/docker-compose.yml` gemountet.

Danach stellt das Skript die Daemon-Binaries für die aktuelle Version bereit und startet die Container
neu, damit die neuen Mounts greifen. Unter **Admin → Updates** erscheinen jetzt die Knöpfe.

### 2. Jede Node, einmalig von Hand

Daemons vor dieser Version (API-Version < 4) können sich noch nicht selbst aktualisieren. Die Seite
**Admin → Updates** zeigt sie als **Manuelles Update nötig** an. Auf jeder dieser Nodes einmal Binary
und `install-daemon.sh` der neuen Version installieren, wie unter
[BETRIEB.md → Node einrichten](BETRIEB.md#node-einrichten) beschrieben:

```bash
sudo ./install-daemon.sh ./gsp-daemon-linux-amd64
```

```bash
sudo systemctl restart gsp-daemon
```

Das Skript richtet dabei auch `gsp-daemon-update.path` und `gsp-daemon-update.service` ein. Ab dann
laufen Daemon-Updates über das Panel.

Ohne Release-Download die Binary auf dem Panel-Host bereitstellen und kopieren. Sie liegt nach
`update.sh install` unter `deploy/update/daemon/gsp-daemon-linux-amd64`:

```bash
scp deploy/update/daemon/gsp-daemon-linux-amd64 deploy/daemon/install-daemon.sh deploy/daemon/gsp-daemon*.service deploy/daemon/gsp-daemon-update.path root@node:/root/
```

## Panel aktualisieren

**Im Browser:** Unter **Admin → Updates** zuerst **Nach Updates suchen**, dann **Jetzt aktualisieren**.
Die Seite zeigt die neuen Commits bzw. die neue Version, den Fortschritt und das Protokoll des letzten
Laufs. Während des Neustarts ist das Panel ein bis zwei Minuten nicht erreichbar. Laufende Gameserver
sind davon nicht betroffen.

**Auf der Kommandozeile:**

```bash
sudo ./deploy/update.sh
```

| Befehl                   | Wirkung                                                    |
| ------------------------ | ---------------------------------------------------------- |
| `update.sh` / `update`   | Nach Updates suchen und nach Rückfrage installieren        |
| `update.sh update --yes` | Ohne Rückfrage installieren                                |
| `update.sh check`        | Nur nach Updates suchen (Ergebnis erscheint auch im Panel) |
| `update.sh daemon`       | Daemon-Binaries für die Nodes neu bauen bzw. laden         |
| `update.sh status`       | Zustand des letzten Updates                                |

Ablauf eines Updates:

1. Datenbank sichern, über den `backup`-Dienst nach `deploy/backups`.
2. Neue Version holen:
   - Ohne `GSP_REGISTRY` (eigener Build): `git merge --ff-only` auf den Upstream-Branch.
   - Mit `GSP_REGISTRY`: neuestes GitHub-Release von `GSP_GITHUB_REPO`, `GSP_TAG` in `deploy/.env` setzen.
3. Daemon-Binaries vorbereiten:
   - Eigener Build: in einem `golang`-Container bauen, für amd64 und arm64.
   - Release: herunterladen und mit `SHA256SUMS` prüfen.
4. `docker compose up -d`, mit `--build` bzw. vorher `pull`. `migrate` wendet neue Migrationen an.
   `GSP_NO_CADDY=true` in `deploy/.env` lässt Caddy aus (Apache-Betrieb).
5. Warten, bis `/api/health` antwortet. Erst dann werden die neuen Daemon-Binaries den Nodes angeboten.

Geht ein Schritt schief, bleibt die bisherige Daemon-Version angeboten. Das Panel zeigt die Meldung und
das Protokoll an. Lokale Änderungen im Checkout verhindern ein Update im Git-Modus, weil das Skript nur
vorspulen darf.

Das Skript lehnt einen zweiten gleichzeitigen Lauf ab. Meldet sich ein Lauf über eine Stunde lang nicht,
zeigt das Panel ihn als hängend an:

```bash
sudo journalctl -u gsp-update -n 100
```

## Nodes aktualisieren

Unter **Admin → Updates → Nodes** steht für jede Node, ob sie aktuell ist. Daneben gibt es
**Aktualisieren** pro Node, **Alle aktualisieren** und den Schalter **Nodes automatisch aktualisieren**.
Der Schalter ist standardmäßig an. Der Worker zieht dann jede Minute erreichbare Nodes ohne
Wartungsmodus nach. Schlägt ein Update fehl, versucht er es nach 30 Minuten erneut.

Auf der Node passiert Folgendes:

1. Der Daemon lädt Binary und gegebenenfalls die neue systemd-Unit vom Panel. Dafür nutzt er seinen
   Node-Token. Er prüft Größe und SHA-256 und führt `gsp-daemon version` mit der neuen Binary aus.
2. Er legt alles unter `<data_directory>/update/` ab und schreibt dort die Datei `ready`.
3. `gsp-daemon-update.path` startet `gsp-daemon apply-update` als root:
   - Prüfsummen erneut prüfen und `check-config` mit der neuen Binary ausführen.
   - Alte Binary sichern, neue einsetzen und `gsp-daemon` neu starten.
   - Läuft der Dienst nach 5 Sekunden nicht, die alte Binary zurückspielen und erneut starten.
4. Nach dem Neustart meldet die Telemetrie die neue Version, und das Panel zeigt **Aktuell**.

Gameserver laufen in eigenen Containern weiter. Nur Konsole, Dateien und SFTP sind für einige Sekunden
nicht erreichbar.

Ergebnis auf der Node prüfen:

```bash
cat /var/lib/gsp/update/status.json
```

```bash
sudo journalctl -u gsp-daemon-update -n 50
```

**Abweichendes `system.data_directory`:** In `/etc/systemd/system/gsp-daemon-update.path` den Pfad
`PathExists=` anpassen, danach `sudo systemctl daemon-reload` und
`sudo systemctl restart gsp-daemon-update.path` ausführen.

## Sicherheit

- Das Panel bietet über `/api/remote/daemon/files/{name}` nur Dateien an, die im aktuellen `manifest.json`
  stehen. Für den Abruf ist der Token einer Node nötig.
- Der Daemon nimmt ein Update nur vom Panel an. Er prüft SHA-256 und Größe aus dem Manifest, und die
  Version der Binary muss zum Manifest passen.
- Den Austausch übernimmt ein eigener root-Dienst. Der Daemon selbst bleibt durch `ProtectSystem=strict`
  eingeschränkt.
- Panel-Aufträge sind nur Dateien in `deploy/update/inbox`. Den Rest des Update-Ordners kann das Panel nur
  lesen, und es hat keinen Zugriff auf den Docker-Socket.
- Benötigt das Admin-Recht **Updates ausführen** (`system.update`). Jede Aktion steht im
  Aktivitätsprotokoll.
