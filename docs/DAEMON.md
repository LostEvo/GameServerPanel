# Daemon einrichten

Der Daemon (`gsp-daemon`) läuft auf jeder Node. Er steuert dort Docker und liefert dem Panel
Systeminfos und Messwerte. Quelltext: [`daemon/`](../daemon), Installation: [`deploy/daemon/`](../deploy/daemon).

## Voraussetzungen

- Linux mit systemd (getestet: Ubuntu 24.04), amd64
- Docker Engine ([Installationsanleitung](https://docs.docker.com/engine/install/ubuntu/))
- Ports in der Firewall: der Daemon-Port (direkt) bzw. 443 (hinter Caddy) und der SFTP-Port (Standard 2022)

## Binary bauen

Mit Go 1.26 im Repository:

```bash
pnpm daemon:build
```

Die Binary liegt danach unter `daemon/dist/gsp-daemon-linux-amd64`. Alternativ steht sie bei jedem
CI-Lauf als Artefakt `gsp-daemon-linux-amd64` bereit.

## Installieren

1. Im Panel unter **Admin → Nodes → Node hinzufügen** die Node anlegen (siehe unten, welche Werte passen).
2. Binary und `deploy/daemon/` auf die Node kopieren und dort ausführen:

   ```bash
   sudo ./install-daemon.sh ./gsp-daemon-linux-amd64
   ```

   Das Skript installiert die Binary nach `/usr/local/bin/gsp-daemon`, legt `/etc/gsp` und
   `/var/lib/gsp` an (nur root) und richtet den systemd-Dienst `gsp-daemon` ein.

3. Den Inhalt von **Nodes → Node → Konfiguration** nach `/etc/gsp/config.yml` kopieren:

   ```bash
   sudo nano /etc/gsp/config.yml
   ```

   ```bash
   sudo chmod 600 /etc/gsp/config.yml
   ```

4. Starten und Protokoll ansehen:

   ```bash
   sudo systemctl restart gsp-daemon
   ```

   ```bash
   journalctl -u gsp-daemon -f
   ```

Innerhalb einer Minute steht die Node im Panel auf **Online**, die Graphen füllen sich ab der
nächsten vollen Minute. Updates: das Skript mit der neuen Binary erneut ausführen; die Konfiguration
bleibt erhalten und der Dienst startet neu.

## Welche Einstellungen passen?

**Panel und Daemon auf demselben Host mit Caddy (lostevo.de):** Caddy belegt die Ports 80 und 443,
deshalb übernimmt Caddy auch TLS für den Daemon.

| Feld im Panel              | Wert               |
| -------------------------- | ------------------ |
| Hostname                   | `node1.lostevo.de` |
| Protokoll                  | HTTPS              |
| Daemon-Port                | `443`              |
| Hinter einem Reverse-Proxy | an                 |
| SFTP-Port                  | `2022`             |

Die erzeugte Konfiguration lässt den Daemon dann nur lokal auf `127.0.0.1:8080` lauschen. Im
Caddyfile:

```caddyfile
node1.lostevo.de {
	reverse_proxy 127.0.0.1:8080
}
```

Caddy reicht später auch die WebSocket-Verbindungen der Konsole durch. SFTP läuft nicht über Caddy,
sondern direkt auf Port 2022.

**Eigener Host ohne Webserver:** Protokoll HTTPS, Daemon-Port `8443`, Proxy aus. Der Daemon holt
sich dann selbst ein Let's-Encrypt-Zertifikat (`tls.mode: "acme"`). Dafür muss Port 80 frei und aus
dem Internet erreichbar sein; Zertifikate liegen in `/var/lib/gsp/certs`.

**Nur im lokalen Netz:** Protokoll HTTP. Browser blockieren die Konsole allerdings, sobald das Panel
selbst über HTTPS läuft.

## Konfiguration

`/etc/gsp/config.yml` erzeugt das Panel. Unbekannte Felder sind ein Fehler, damit Tippfehler
auffallen. Optionale Felder mit Standardwert:

| Feld                | Standard               | Bedeutung                                        |
| ------------------- | ---------------------- | ------------------------------------------------ |
| `api.tls.email`     | leer                   | E-Mail für Ablaufwarnungen von Let's Encrypt     |
| `api.tls.http_port` | `80`                   | Port für die ACME-Prüfung (nur bei `mode: acme`) |
| `docker.socket`     | `/var/run/docker.sock` | Docker-Socket                                    |

Prüfen ohne Neustart:

```bash
sudo gsp-daemon check-config
```

## Was der Daemon bisher kann

| Endpunkt                              | Token | Inhalt                                                     |
| ------------------------------------- | ----- | ---------------------------------------------------------- |
| `GET /api/health`                     | nein  | `{"status":"ok"}` für Proxy- und Monitoring-Checks         |
| `GET /api/system`                     | ja    | Version, Betriebssystem, Kernel, CPU, RAM, Disk, Docker    |
| `GET /api/metrics?since`              | ja    | Minutenwerte der letzten 24 h (CPU, RAM, Disk, Netzwerk)   |
| `GET /api/servers`                    | ja    | Zustand aller Server der Node                              |
| `PUT /api/servers/{uuid}`             | ja    | Konfiguration vom Panel übernehmen (201 neu, 200 geändert) |
| `GET /api/servers/{uuid}`             | ja    | Zustand und die letzten 500 Konsolenzeilen                 |
| `DELETE /api/servers/{uuid}`          | ja    | Container, Dateien, Protokolle und Konfiguration löschen   |
| `POST /api/servers/{uuid}/install`    | ja    | `{"reinstall":bool}` – Install-Skript im Install-Container |
| `GET /api/servers/{uuid}/install-log` | ja    | `{"running":bool,"lines":[…]}`                             |
| `POST /api/servers/{uuid}/power`      | ja    | `{"action":"start"\|"stop"\|"restart"\|"kill"}` → 202      |
| `POST /api/servers/{uuid}/commands`   | ja    | `{"command":"…"}` an die Konsole → 204                     |

Der Token steht als `Authorization: Bearer <token_id>.<token>` im Header. Fehler kommen als
`{"error":"<code>","message":"…"}`, z. B. `server_not_found` (404), `server_installing`,
`server_suspended`, `server_running`, `server_not_running`, `disk_exceeded` (409),
`docker_unavailable` (503) oder `invalid_config` (422).

### Game-Server

- **Das Panel ist die Quelle der Wahrheit.** Beim Start lädt der Daemon alle Server seiner Node über
  `GET {panel_url}/api/remote/servers` (seitenweise); ist das Panel nicht erreichbar, nutzt er die
  gespeicherten Kopien unter `/var/lib/gsp/servers/<uuid>.json`. Laufende Server überstehen einen
  Neustart oder ein Update des Daemons: er verbindet sich wieder mit ihren Containern.
- **Dateien:** Serverdaten unter `/var/lib/gsp/volumes/<uuid>`, Installationsprotokolle unter
  `/var/lib/gsp/logs/<uuid>/install.log`, Install-Skripte nur während der Installation unter
  `/var/lib/gsp/install/<uuid>`.
- **Installation:** Das Skript des Eggs läuft als root im Install-Image des Eggs, mit
  `/mnt/server` (Serverdateien) und `/mnt/install` (Skript, nur lesbar). Danach gehören alle Dateien
  dem Container-Nutzer 988. Das Ergebnis meldet der Daemon an
  `POST {panel_url}/api/remote/servers/{uuid}/install`, bei Ausfall des Panels mit Wiederholungen.
  Wird der Daemon während einer Installation beendet, meldet er sie beim nächsten Start als
  fehlgeschlagen.
- **Container:** Nutzer `988:988`, nur lesbares Root-Dateisystem mit `/tmp` als tmpfs,
  `no-new-privileges`, entzogene Capabilities, höchstens 512 Prozesse, Ports für TCP und UDP je
  Allocation, Netzwerk `gsp0`. Der Arbeitsspeicher bekommt wie bei Wings etwas Aufschlag (15 % bis
  2 GiB, 10 % bis 4 GiB, sonst 5 %).
- **Vor jedem Start** passt der Daemon die Konfigurationsdateien des Eggs an (z. B. `server-port` in
  `server.properties`); Platzhalter wie `{{server.build.default.port}}` oder `{{env.NAME}}` werden
  dabei ersetzt.
- **Stoppen:** Stoppbefehl oder Signal des Eggs, nach `stop_timeout` SIGTERM, nach weiteren 30 s
  SIGKILL. „Beenden erzwingen“ schickt sofort SIGKILL.
- **Absturz:** Mit „Neustart nach Absturz“ startet der Server nach 10 s, 30 s und 60 s neu, höchstens so
  oft wie eingestellt in 10 Minuten.
- **Speicherplatz:** Der Daemon misst die Server-Verzeichnisse jede Minute. Wer sein Limit überschreitet,
  wird gestoppt und lässt sich erst nach dem Aufräumen wieder starten.

Konsole im Browser, Dateien und SFTP folgen in den nächsten Schritten.

### Integrationstest mit Docker

```bash
cd daemon && sudo make integration
```

Der Test baut ein kleines Test-Image lokal (ohne Registry), legt einen Server an und prüft
Installation, Start, Konfigurationsdatei, Befehle, Stopp, Absturz mit Neustart, Kill und Löschen
gegen das echte Docker.

## Fehlersuche

| Anzeige im Panel                     | Ursache und Lösung                                                                                                |
| ------------------------------------ | ----------------------------------------------------------------------------------------------------------------- |
| „Keine Verbindung zum Daemon“        | Dienst läuft nicht (`systemctl status gsp-daemon`), Firewall, oder falscher Daemon-Port im Panel                  |
| „Der Daemon hat den Token abgelehnt“ | Konfiguration nach einem Token-Reset nicht aktualisiert: neu kopieren und Dienst neu starten                      |
| „Docker läuft nicht“                 | `sudo systemctl enable --now docker`                                                                              |
| Installation fehlgeschlagen          | Installationsprotokoll in der Server-Übersicht; häufig fehlt Internet für Downloads oder eine Variable ist falsch |
| Server bleibt bei „Startet“          | Die Startmeldung des Eggs (`startup.done`) passt nicht zur Ausgabe; die letzte Ausgabe zeigt, was kommt           |
| Dienst startet nicht                 | `journalctl -u gsp-daemon -n 50`; häufig belegter Port oder Port 80 bei ACME (dann Proxy-Variante nutzen)         |
