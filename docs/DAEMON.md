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

| Endpunkt                 | Token | Inhalt                                                   |
| ------------------------ | ----- | -------------------------------------------------------- |
| `GET /api/health`        | nein  | `{"status":"ok"}` für Proxy- und Monitoring-Checks       |
| `GET /api/system`        | ja    | Version, Betriebssystem, Kernel, CPU, RAM, Disk, Docker  |
| `GET /api/metrics?since` | ja    | Minutenwerte der letzten 24 h (CPU, RAM, Disk, Netzwerk) |

Der Token steht als `Authorization: Bearer <token_id>.<token>` im Header. Der Messverlauf wird alle
10 Minuten und beim Beenden in `/var/lib/gsp/metrics.json` gespeichert und überdauert so Neustarts
und Updates. Server-Steuerung, Konsole, Dateien und SFTP folgen in den nächsten Schritten.

## Fehlersuche

| Anzeige im Panel                     | Ursache und Lösung                                                                                        |
| ------------------------------------ | --------------------------------------------------------------------------------------------------------- |
| „Keine Verbindung zum Daemon“        | Dienst läuft nicht (`systemctl status gsp-daemon`), Firewall, oder falscher Daemon-Port im Panel          |
| „Der Daemon hat den Token abgelehnt“ | Konfiguration nach einem Token-Reset nicht aktualisiert: neu kopieren und Dienst neu starten              |
| „Docker läuft nicht“                 | `sudo systemctl enable --now docker`                                                                      |
| Dienst startet nicht                 | `journalctl -u gsp-daemon -n 50`; häufig belegter Port oder Port 80 bei ACME (dann Proxy-Variante nutzen) |
