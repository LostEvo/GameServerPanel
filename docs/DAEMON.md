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

| Feld                        | Standard               | Bedeutung                                                  |
| --------------------------- | ---------------------- | ---------------------------------------------------------- |
| `api.tls.email`             | leer                   | E-Mail für Ablaufwarnungen von Let's Encrypt               |
| `api.tls.http_port`         | `80`                   | Port für die ACME-Prüfung (nur bei `mode: acme`)           |
| `docker.socket`             | `/var/run/docker.sock` | Docker-Socket                                              |
| `system.log_retention_days` | `14`                   | Tage, die Konsolen-Logs je Server erhalten bleiben (1–365) |

Prüfen ohne Neustart:

```bash
sudo gsp-daemon check-config
```

## Was der Daemon bisher kann

| Endpunkt                                       | Token | Inhalt                                                     |
| ---------------------------------------------- | ----- | ---------------------------------------------------------- |
| `GET /api/health`                              | nein  | `{"status":"ok"}` für Proxy- und Monitoring-Checks         |
| `GET /api/system`                              | ja    | Version, Betriebssystem, Kernel, CPU, RAM, Disk, Docker    |
| `GET /api/metrics?since`                       | ja    | Minutenwerte der letzten 24 h (CPU, RAM, Disk, Netzwerk)   |
| `GET /api/servers`                             | ja    | Zustand aller Server der Node                              |
| `PUT /api/servers/{uuid}`                      | ja    | Konfiguration vom Panel übernehmen (201 neu, 200 geändert) |
| `GET /api/servers/{uuid}`                      | ja    | Zustand und die letzten 500 Konsolenzeilen                 |
| `DELETE /api/servers/{uuid}`                   | ja    | Container, Dateien, Protokolle und Konfiguration löschen   |
| `POST /api/servers/{uuid}/install`             | ja    | `{"reinstall":bool}` – Install-Skript im Install-Container |
| `GET /api/servers/{uuid}/install-log`          | ja    | `{"running":bool,"lines":[…]}`                             |
| `POST /api/servers/{uuid}/power`               | ja    | `{"action":"start"\|"stop"\|"restart"\|"kill"}` → 202      |
| `POST /api/servers/{uuid}/commands`            | ja    | `{"command":"…"}` an die Konsole → 204                     |
| `GET /api/servers/{uuid}/logs`                 | ja    | Tage mit Konsolen-Log (Datum, Größe, komprimiert)          |
| `GET /api/servers/{uuid}/logs/{date}`          | ja    | `?q=&system=1&limit=` – Zeilen eines Tages, höchstens 5000 |
| `GET /api/servers/{uuid}/logs/{date}/download` | ja    | Log eines Tages als Textdatei                              |
| `POST /api/servers/{uuid}/ws/revoke`           | ja    | `{"users":[…]}` – offene Konsolen dieser Nutzer trennen    |
| `GET /api/metrics/servers?since`               | ja    | Minutenwerte aller Server (CPU, RAM, Disk, Netzwerk)       |
| `GET /api/servers/{uuid}/ws`                   | JWT   | WebSocket der Browser-Konsole, siehe unten                 |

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

Dateien und SFTP folgen im nächsten Schritt.

### Konsole (WebSocket)

Der Browser verbindet sich direkt mit dem Daemon, das Panel liegt nicht dazwischen.

1. Der Browser holt beim Panel ein Ticket (`POST /api/servers/{shortId}/websocket`). Das Panel prüft
   Sitzung, Rechte und Sperre und gibt die WebSocket-Adresse und einen Token zurück.
2. Der Token ist ein JWT mit Ed25519 (`EdDSA`), 10 Minuten gültig, höchstens 15. Er enthält Node,
   Server, Nutzer, Rechte und eine eindeutige ID. Den Schlüssel leitet das Panel aus `APP_KEY` ab.
   Die öffentlichen Schlüssel holt der Daemon über `GET {panel_url}/api/remote/keys`.
3. Der `Origin` des Browsers muss zu `panel_url` passen. Die erste Nachricht muss innerhalb von
   10 s `{"type":"auth","token":"…"}` sein.
4. Danach schickt der Daemon `auth_ok`, `ready` mit den letzten 500 Zeilen und dem Zustand, und dann
   laufend `console`, `install`, `status` und jede Sekunde `stats`. Kurz vor Ablauf kommt
   `token_expiring`; der Browser schickt dann einen neuen Token, ohne die Verbindung zu trennen.
5. Befehle (`{"type":"command"}`) brauchen das Recht `console.write`. Höchstens 10 pro Sekunde
   (20 auf einmal) sind erlaubt. Jeder Befehl wird ans Panel gemeldet
   (`POST {panel_url}/api/remote/activity`) und landet im Aktivitätsprotokoll.

Schließcodes: `4001` Anmeldung fehlgeschlagen, `4002` Token abgelaufen, `4003` Zugriff entzogen
(z. B. nach einem Besitzerwechsel), `4004` Server gelöscht, `4005` Server gesperrt, `4008` Client
zu langsam, `1001` Daemon fährt herunter. Bei 4002, 4003 und 4008 holt der Browser sofort einen neuen
Token. Bei 4004 und 4005 bleibt die Verbindung zu. Sonst versucht er es nach 1, 2, 5, 10 und 30 s erneut.

### Konsolen-Logs und Messwerte

- Die gesamte Ausgabe, Installation und Meldungen des Daemons (`[GSP]`) landen mit Zeitstempel unter
  `/var/lib/gsp/logs/<uuid>/console-YYYY-MM-DD.log`. Ab dem Folgetag werden die Dateien mit gzip
  komprimiert, nach `log_retention_days` gelöscht.
- Die Suche läuft auf der Node. „Nur Systemzeilen“ zeigt Zeilen von Daemon und Installation.
- Für jeden laufenden Server speichert der Daemon 24 h Minutenwerte. Sie bleiben über Neustarts
  erhalten. Der Worker des Panels holt sie jede Minute ab.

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
