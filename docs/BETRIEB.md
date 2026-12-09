# Betrieb

Diese Anleitung beschreibt, wie das Panel auf einem eigenen Linux-Server läuft: Installation, Nodes,
Updates, Sicherungen und Fehlersuche. Die lokale Entwicklung steht in der [README](../README.md),
Details zum Daemon in [DAEMON.md](DAEMON.md).

## Überblick

`deploy/docker-compose.yml` startet alles, was das Panel braucht:

| Dienst    | Aufgabe                                                                    |
| --------- | -------------------------------------------------------------------------- |
| `caddy`   | TLS mit Let's Encrypt, Reverse-Proxy auf Port 80/443 (Netzwerk des Hosts)  |
| `panel`   | Next.js-Panel, nur unter `127.0.0.1:${PANEL_PORT}` erreichbar              |
| `worker`  | Hintergrundaufgaben: Aufräumen, Node-Telemetrie, Verdichtung der Messwerte |
| `mariadb` | Datenbank (Volume `mariadb`)                                               |
| `redis`   | Warteschlangen, Rate-Limits, Cache (Volume `redis`)                        |
| `migrate` | läuft bei jedem Start einmal: Migrationen und Seed, danach beendet er sich |
| `backup`  | tägliche Sicherung der Datenbank nach `deploy/backups/`                    |

Die Game-Server laufen nicht im Panel, sondern auf **Nodes**: Linux-Hosts mit Docker und dem Daemon
`gsp-daemon`. Panel und Node dürfen derselbe Server sein.

Umzug aus Pelican (Wings und Daemon nebeneinander, Dateien übernehmen): [`IMPORT.md`](IMPORT.md).

Läuft auf dem Server schon Apache, ersetzt er Caddy: [Apache statt Caddy](#apache-statt-caddy).
REST-API und API-Schlüssel: [`API.md`](API.md).

Alle Container laufen ohne Root-Rechte (außer MariaDB, Redis und Caddy in ihren offiziellen Images),
mit schreibgeschütztem Dateisystem, ohne Linux-Capabilities und mit `no-new-privileges`.

## Voraussetzungen

- Linux-Server mit Docker Engine und dem Compose-Plugin
  ([Installationsanleitung](https://docs.docker.com/engine/install/ubuntu/)), mindestens 2 GB RAM
  und 10 GB freier Speicher für das Panel allein.
- Eine Domain für das Panel. Ein **A-Record** (und bei IPv6 ein **AAAA-Record**) zeigt auf den Server,
  z. B. `panel.example.com`.
- Für jede Node mit eigener Domain (empfohlen) ebenfalls ein Record, z. B. `node1.example.com`.
- Ports 80 und 443 sind frei und von außen erreichbar.

## Installation

### Mit dem Installer (empfohlen)

1. Per SSH als Nutzer mit sudo-Rechten auf dem Server anmelden und ausführen:

   ```bash
   curl -fsSL https://raw.githubusercontent.com/LostEvo/GameServerPanel/main/deploy/install.sh | sudo bash
   ```

   Der Installer fragt nach
   - der **Domain des Panels** (z. B. `panel.example.com`),
   - der **E-Mail-Adresse** für Let's Encrypt,
   - ob auf diesem Server **auch Game-Server laufen** sollen, und wenn ja, nach der **Domain der Node**
     (z. B. `node1.example.com`, eigener A-Record auf denselben Server).

   Danach installiert er Docker (falls nötig), klont Caracal nach `/opt/gsp`, erzeugt `deploy/.env` mit neuen
   Schlüsseln, startet alle Dienste, richtet den Update-Dienst ein und baut den Daemon für die Nodes. Der
   erste Lauf dauert einige Minuten. Bei aktivem ufw gibt er die Ports 80, 443 (und 2022 für die Node) frei.

2. Am Ende stehen die Adresse und ein **Einrichtungscode** im Terminal:

   ```text
    Weiter im Browser:  https://panel.example.com/setup
    Einrichtungscode:   3f9a1c-7be204
   ```

3. Im Browser `https://<Domain>/setup` öffnen:
   - **Konto:** Einrichtungscode, Name des Panels und das Administrator-Konto. Ohne den Code kann niemand
     sonst das erste Konto anlegen (der Code steht auch als `SETUP_TOKEN` in `deploy/.env`).
   - **Node:** Name, Domain, Arbeitsspeicher und Speicherplatz für Game-Server. „Auf diesem Server“ ist
     vorausgewählt, wenn du das im Installer angegeben hast.
   - **Installation:** **Installationsbefehl erzeugen**, kopieren und auf dem Server der Node ausführen
     (bei „Auf diesem Server“ also auf demselben Server). Nach etwa einer Minute ist die Node online.

4. Unter **Nodes → Node → Allocations** die Ports für Game-Server anlegen. Unter **Admin → Einstellungen**
   lassen sich Registrierung und E-Mail-Versand (SMTP) einrichten, Discord-Login: [DISCORD.md](DISCORD.md).

Optionen für Skripte und Sonderfälle (`sudo deploy/install.sh --help`):

| Option                       | Wirkung                                                    |
| ---------------------------- | ---------------------------------------------------------- |
| `--domain`, `--email`        | Antworten vorgeben; mit `--yes` ganz ohne Rückfragen       |
| `--node-domain`, `--no-node` | Node auf diesem Server mit dieser Domain bzw. keine        |
| `--no-caddy`                 | 80/443 gehören schon einem Webserver (Apache, siehe unten) |
| `--dir`, `--branch`          | Zielordner (Standard `/opt/gsp`) und Branch beim Klonen    |

Ein zweiter Lauf auf demselben Server ändert keine Schlüssel; er baut und startet das Panel nur neu.

### Von Hand

1. Repository holen:

   ```bash
   git clone https://github.com/lostevo/gameserverpanel.git /opt/gsp
   ```

   ```bash
   cd /opt/gsp
   ```

2. Umgebung anlegen:

   ```bash
   cp deploy/.env.example deploy/.env
   ```

   ```bash
   chmod 600 deploy/.env
   ```

3. Geheimnisse erzeugen und in `deploy/.env` eintragen:

   ```bash
   printf 'APP_KEY=%s\nAUTH_SECRET=%s\nDB_PASSWORD=%s\nDB_ROOT_PASSWORD=%s\n' "$(openssl rand -base64 32)" "$(openssl rand -base64 48)" "$(openssl rand -hex 24)" "$(openssl rand -hex 24)"
   ```

   Die Ausgabe ersetzt die leeren Zeilen in `deploy/.env`. Außerdem `PANEL_DOMAIN`, `APP_URL`
   (`https://` + Domain) und `ACME_EMAIL` setzen.

   > `APP_KEY` verschlüsselt Daemon-Tokens, 2FA-Geheimnisse und weitere Daten in der Datenbank.
   > Nach dem ersten Start darf er sich **nie** ändern. Bewahre `deploy/.env` zusätzlich an einem
   > sicheren Ort auf (z. B. im Passwort-Manager).

4. Den ersten Admin festlegen, eine der Varianten:
   - `SETUP_TOKEN` setzen (z. B. `openssl rand -hex 6`): Das erste Konto legt im Browser unter `/setup` an,
     wer diesen Code kennt.
   - `SEED_ADMIN_EMAIL`, `SEED_ADMIN_USERNAME`, `SEED_ADMIN_PASSWORD`: Das Konto entsteht beim Start.
   - Nichts davon: Der erste Nutzer, der `/setup` aufruft, wird Root-Admin. Dann direkt nach dem Start
     einrichten.

5. Bauen und starten:

   ```bash
   docker compose -f deploy/docker-compose.yml up -d --build
   ```

   Der erste Build dauert einige Minuten. Den Zustand zeigt:

   ```bash
   docker compose -f deploy/docker-compose.yml ps
   ```

   `migrate` steht danach auf „Exited (0)“, alle anderen Dienste auf „healthy“ bzw. „running“.

6. Update-Dienst einrichten (Updates per Klick, Daemon-Dateien für den Installationsbefehl der Nodes):

   ```bash
   sudo deploy/update.sh install
   ```

7. `https://<PANEL_DOMAIN>/setup` öffnen. Caddy holt das Zertifikat beim ersten Aufruf; das kann einige
   Sekunden dauern.

Fehlt ein Pflichtwert in `deploy/.env`, bricht Compose mit einer Meldung wie
`required variable APP_KEY is missing a value` ab. Startet das Panel mit ungültigen Werten (z. B.
`APP_KEY` nicht 32 Byte), beendet es sich und nennt den Fehler im Log.

## Node einrichten

### Automatisch (empfohlen)

1. Im Panel unter **Admin → Standorte** einen Standort und unter **Admin → Nodes** die Node anlegen.
   Welche Einstellungen passen, steht in [DAEMON.md](DAEMON.md#welche-einstellungen-passen).
2. Danach öffnet sich **Konfiguration**. Dort **Installationsbefehl erzeugen** klicken und den Befehl kopieren,
   z. B.:

   ```bash
   curl -fsSL 'https://panel.example.com/api/install/node' | sudo bash -s -- gspi_…
   ```

3. Den Befehl per SSH auf dem Host der Node ausführen (Ubuntu oder Debian mit systemd). Er
   - installiert Docker, falls es fehlt (`--no-docker` am Ende verhindert das),
   - lädt Daemon und Konfiguration vom Panel und legt sie unter `/usr/local/bin/gsp-daemon` und
     `/etc/gsp/config.yml` ab (eine vorhandene Konfiguration wird gesichert),
   - richtet `gsp-daemon` und den Update-Dienst ein und startet den Daemon,
   - gibt bei aktivem ufw die Ports von Daemon und SFTP frei (`--no-firewall` verhindert das).
4. Innerhalb einer Minute steht die Node im Panel auf **Online**. Unter **Allocations** die Ports für
   Game-Server hinzufügen (z. B. `25565-25600`) und in der Firewall freigeben.

Der Befehl gilt eine Stunde und nur einmal; er enthält ein Einmal-Token, nicht den Token der Node. Ein neu
erzeugter Befehl macht den vorherigen ungültig. Die Daemon-Dateien kommen vom Panel selbst. Meldet die Seite
„Noch keine Daemon-Dateien“, auf dem Panel-Server einmal den Update-Dienst einrichten (der Installer des
Panels macht das automatisch):

```bash
sudo /opt/gsp/deploy/update.sh install
```

### Von Hand

1. Node im Panel anlegen (wie oben).
2. Die Daemon-Binary herunterladen. Jedes Release enthält Binaries für amd64 und arm64, das
   Installationsskript, die systemd-Units (Daemon und Selbstupdate) und `SHA256SUMS`:

   ```bash
   VERSION=0.2.0
   ```

   ```bash
   mkdir -p ~/gsp-daemon && cd ~/gsp-daemon
   ```

   ```bash
   for f in gsp-daemon-linux-amd64 install-daemon.sh gsp-daemon.service gsp-daemon-update.path gsp-daemon-update.service SHA256SUMS; do curl -fLO "https://github.com/lostevo/gameserverpanel/releases/download/v$VERSION/$f"; done
   ```

   ```bash
   sha256sum --check --ignore-missing SHA256SUMS
   ```

   Alle Zeilen müssen `OK` melden. Auf arm64-Hosts `gsp-daemon-linux-arm64` laden.

3. Installieren und die Konfiguration aus **Nodes → Node → Konfiguration** („Von Hand einrichten“) nach
   `/etc/gsp/config.yml` kopieren:

   ```bash
   chmod +x install-daemon.sh && sudo ./install-daemon.sh ./gsp-daemon-linux-amd64
   ```

   ```bash
   sudo nano /etc/gsp/config.yml
   ```

   ```bash
   sudo systemctl restart gsp-daemon
   ```

4. Innerhalb einer Minute steht die Node im Panel auf **Online**. Unter **Allocations** die Ports für
   Game-Server hinzufügen (z. B. `25565-25600`).

### Node auf demselben Server wie das Panel

Caddy belegt bereits 80 und 443. Der Daemon lauscht deshalb lokal und Caddy leitet weiter. Hast du die
Node-Domain im Installer angegeben, sind beide Schritte schon erledigt (`deploy/caddy/sites/node.caddy` und im
Assistenten „Auf diesem Server“). Sonst:

1. Im Panel für die Node Protokoll **HTTPS**, Daemon-Port **443** und **Hinter einem Reverse-Proxy**
   wählen. Die erzeugte Konfiguration lässt den Daemon dann nur unter `127.0.0.1:8443` ohne eigenes
   TLS lauschen.
2. Die Caddy-Seite anlegen und die Domain der Node eintragen:

   ```bash
   cp deploy/caddy/sites/node.caddy.example deploy/caddy/sites/node.caddy
   ```

   ```bash
   nano deploy/caddy/sites/node.caddy
   ```

   ```bash
   docker compose -f deploy/docker-compose.yml restart caddy
   ```

SFTP (Port 2022) und die Game-Server-Ports laufen nicht über Caddy und werden direkt freigegeben.

### Apache statt Caddy

Läuft auf dem Server schon Apache (z. B. für andere Webseiten), sind 80 und 443 belegt und Caddy startet
nicht (`listen tcp :443: bind: address already in use`). Dann übernimmt Apache die Rolle von Caddy:

1. Den Stack ohne Caddy starten. `PANEL_PORT` in `deploy/.env` auf einen freien Port setzen, falls 3000
   belegt ist:

   ```bash
   docker compose -f deploy/docker-compose.yml up -d --build --scale caddy=0
   ```

   Auch bei späteren `up`-Aufrufen (Updates) `--scale caddy=0` anhängen, sonst versucht Compose Caddy
   wieder zu starten.

2. Module aktivieren (`proxy_wstunnel` nur, wenn eine Node auf demselben Host läuft):

   ```bash
   sudo a2enmod proxy proxy_http proxy_wstunnel headers ssl rewrite
   ```

3. Das Zertifikat holen, **bevor** die neue Seite aktiv ist. Apache startet nicht, wenn eine Seite auf ein
   Zertifikat verweist, das es noch nicht gibt:

   ```bash
   sudo certbot certonly --apache -d panel.example.com
   ```

4. Die Beispielseite kopieren und Domain sowie Port (`PANEL_PORT`) anpassen:

   ```bash
   sudo cp deploy/apache/gsp-panel.conf.example /etc/apache2/sites-available/gsp-panel.conf
   ```

   ```bash
   sudo nano /etc/apache2/sites-available/gsp-panel.conf
   ```

5. Aktivieren, prüfen und neu laden:

   ```bash
   sudo a2ensite gsp-panel
   ```

   ```bash
   sudo apachectl configtest
   ```

   ```bash
   sudo systemctl reload apache2
   ```

`APP_URL` in `deploy/.env` ist die Domain, unter der Apache das Panel ausliefert (`https://panel.example.com`).
Die Beispielseite verwirft ein vom Client mitgeschicktes `X-Forwarded-For`; nur so ist die IP im
Aktivitätsprotokoll, für Rate-Limits und für IP-Freigaben von API-Schlüsseln verlässlich.

Für eine Node auf demselben Host gilt dasselbe mit `deploy/apache/gsp-node.conf.example` (Zertifikat für die
Node-Domain holen, kopieren, anpassen, `a2ensite gsp-node`). Im Panel für die Node Protokoll **HTTPS**,
Daemon-Port **443** und **Hinter einem Reverse-Proxy** wählen. Die Konsole braucht WebSockets
(`upgrade=websocket`, ab Apache 2.4.47).

Erneuert certbot die Zertifikate, lädt es Apache selbst neu. Ob das klappt, zeigt:

```bash
sudo certbot renew --dry-run
```

### Firewall

Von außen erreichbar sein müssen:

| Port                      | Wofür                                                          |
| ------------------------- | -------------------------------------------------------------- |
| 80, 443/tcp               | Panel (Caddy); bei Nodes mit `tls.mode: acme` Port 80 für ACME |
| 8443/tcp                  | Daemon-API, wenn kein Reverse-Proxy davor steht                |
| 2022/tcp                  | SFTP                                                           |
| Allocation-Ports, tcp+udp | Game-Server, z. B. 25565–25600                                 |

Mit ufw:

```bash
sudo ufw allow 80/tcp && sudo ufw allow 443/tcp && sudo ufw allow 2022/tcp
```

```bash
sudo ufw allow 25565:25600/tcp && sudo ufw allow 25565:25600/udp
```

Docker trägt veröffentlichte Container-Ports an ufw vorbei in iptables ein. Die Ports eines laufenden
Game-Servers sind damit immer offen; die Firewall schützt nur die übrigen Dienste des Hosts. MariaDB,
Redis und das Panel selbst veröffentlichen keine Ports nach außen (das Panel nur auf `127.0.0.1`).

## Updates

Am einfachsten mit dem Update-Skript bzw. per Klick unter **Admin → Updates**. Einrichtung, Ablauf und
Rollback stehen in [UPDATES.md](UPDATES.md):

```bash
sudo ./deploy/update.sh install
```

Danach aktualisiert ein Klick das Panel, und die Nodes holen sich die passende Daemon-Version selbst.
Daemons vor API-Version 4 brauchen dafür einmal ein manuelles Update (unten).

### Von Hand

**Panel** (eigener Build):

```bash
cd /opt/gsp && git pull
```

```bash
docker compose -f deploy/docker-compose.yml up -d --build
```

Mit fertigen Images aus einem Release stattdessen in `deploy/.env` `GSP_REGISTRY=ghcr.io/lostevo/`
und `GSP_TAG=<Version>` setzen, dann:

```bash
docker compose -f deploy/docker-compose.yml pull
```

```bash
docker compose -f deploy/docker-compose.yml up -d
```

Mit Apache statt Caddy jeweils `--scale caddy=0` anhängen.

`migrate` wendet neue Migrationen beim Start an, bevor Panel und Worker hochfahren. Vor größeren
Updates eine Sicherung anlegen (siehe unten).

**Daemon:** Panel und Daemon immer auf denselben Stand bringen. Die neue Binary wie bei der Installation
laden, prüfen und `install-daemon.sh` erneut ausführen, danach `sudo systemctl restart gsp-daemon`.
Konfiguration und Server bleiben erhalten, laufende Game-Server laufen weiter.

Ohne Release lässt sich die Binary auf dem Panel-Server aus demselben Checkout bauen (ohne lokal
installiertes Go):

```bash
docker run --rm -v /opt/gsp:/src -w /src/daemon golang:1.26 make build
```

Die Binary liegt dann unter `/opt/gsp/daemon/dist/gsp-daemon-linux-amd64` (für arm64 `GOARCH=arm64` an
`make` anhängen).

**Versionen prüfen:** Unter **Admin → Nodes** steht „Daemon veraltet“, wenn ein Daemon eine ältere
API-Version spricht als das Panel; die Node-Seite nennt Daemon-Version (Commit, z. B. `3aeb9eb`) und
API-Version. Auf der Node selbst:

```bash
gsp-daemon version
```

Die Daemon-Version sollte dem Commit des Panels entsprechen (`git -C /opt/gsp log -1 --format=%h`).
Anfragen an einen veralteten Daemon schlagen mit „Der Daemon auf der Node ist veraltet“ fehl statt mit
einer allgemeinen Meldung.

## Sicherungen

Der Dienst `backup` sichert die Datenbank täglich um `BACKUP_HOUR` Uhr (UTC) nach
`deploy/backups/gsp-JJJJ-MM-TT_HHMMSS.sql.gz` und löscht Dateien älter als `BACKUP_KEEP_DAYS` Tage.
Beim Start wird sofort gesichert, wenn es für den Tag noch keine Sicherung gibt.

Sofort sichern:

```bash
docker compose -f deploy/docker-compose.yml exec backup /backup.sh now
```

Zum vollständigen Wiederherstellen gehören **die Datenbank-Sicherung und `deploy/.env`**: Ohne den
passenden `APP_KEY` lassen sich die verschlüsselten Daten nicht mehr lesen. Kopiere beides regelmäßig
auf einen anderen Rechner. Die Dateien der Game-Server liegen auf den Nodes unter
`/var/lib/gsp/volumes/` und sind nicht Teil dieser Sicherung.

Wiederherstellen (überschreibt die aktuelle Datenbank):

```bash
docker compose -f deploy/docker-compose.yml stop panel worker
```

```bash
gunzip -c deploy/backups/gsp-2026-12-07_040000.sql.gz | docker compose -f deploy/docker-compose.yml exec -T mariadb sh -c 'mariadb -uroot -p"$MARIADB_ROOT_PASSWORD"'
```

```bash
docker compose -f deploy/docker-compose.yml up -d
```

Die Sicherung enthält `DROP TABLE`-Anweisungen; Tabellen, die es in der Sicherung nicht gibt, bleiben
bestehen. Für einen sauberen Stand vorher die Datenbank löschen und neu anlegen
(`DROP DATABASE gsp; CREATE DATABASE gsp;`).

## Protokolle und Zustand

```bash
docker compose -f deploy/docker-compose.yml logs -f panel worker
```

```bash
curl -fsS https://<PANEL_DOMAIN>/api/health
```

Der Health-Check meldet `{"status":"ok"}`, wenn Datenbank und Redis erreichbar sind; andernfalls
HTTP 503 mit `"status":"degraded"`; unter `checks` steht, welcher Teil fehlt. Docker nutzt ihn für den Zustand des `panel`-Containers.

Das **Aktivitätsprotokoll** zeigt, wer was getan hat: Admins unter **Admin → Aktivität**, Nutzer für
ihr Konto unter **Konto → Aktivität** und pro Server im Reiter **Aktivität** (mit dem Recht
„Aktivität ansehen“). Einträge werden nach der eingestellten Aufbewahrung (Standard 90 Tage) gelöscht.

## Sicherheit

- Das Panel setzt eine Content-Security-Policy mit Nonce, `X-Frame-Options`, `Referrer-Policy` und
  bei `https://` HSTS (1 Jahr). Cookies sind dann `Secure` und tragen das Präfix `__Host-`.
- Anmeldungen sind gedrosselt (8 Versuche pro Konto, 30 pro IP im Zeitfenster). Hinter Caddy sieht
  das Panel die echte Client-IP. Steht ein weiterer Proxy (z. B. Cloudflare) davor, muss Caddy dessen
  Adressbereiche als `trusted_proxies` kennen, sonst gilt die Drosselung für die IP des Proxys.
- Der Daemon läuft als root (er verwaltet Docker und die Dateirechte der Server), aber mit stark
  eingeschränkter systemd-Unit: nur nötige Capabilities, schreibgeschützt außer `/var/lib/gsp`, keine
  neuen Namespaces. Mit `systemd-analyze security gsp-daemon` lässt sich das prüfen.
- Bei Verdacht auf ein kompromittiertes Node-Token: **Nodes → Node → Token zurücksetzen**,
  Konfiguration neu kopieren und den Dienst neu starten.

## Fehlersuche

| Problem                                                       | Ursache und Lösung                                                                                                                                                                                                                                                                                                                                                                                     |
| ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Compose meldet `required variable … is missing a value`       | Wert in `deploy/.env` fehlt                                                                                                                                                                                                                                                                                                                                                                            |
| `migrate` endet mit Fehler                                    | `docker compose -f deploy/docker-compose.yml logs migrate`; meist falsches `DB_PASSWORD` nach Änderung                                                                                                                                                                                                                                                                                                 |
| Panel startet nicht, Log nennt `APP_KEY`                      | Wert ist kein Base64 von 32 Byte; mit `openssl rand -base64 32` erzeugen (nur bei Neuinstallation)                                                                                                                                                                                                                                                                                                     |
| Kein Zertifikat, Browser meldet TLS-Fehler                    | DNS zeigt nicht auf den Server oder Port 80 ist gesperrt; `docker compose … logs caddy`                                                                                                                                                                                                                                                                                                                |
| Anmeldung klappt, aber man landet wieder auf dem Login        | `APP_URL` passt nicht zur aufgerufenen Adresse (Schema und Domain prüfen)                                                                                                                                                                                                                                                                                                                              |
| „Zu viele Versuche“ beim Login                                | Drosselung abwarten (15 Minuten) oder Zähler leeren: `docker compose … exec redis redis-cli --scan --pattern 'ratelimit:login:*'` und die Schlüssel mit `del` löschen                                                                                                                                                                                                                                  |
| Konsole verbindet nicht                                       | Nach drei Versuchen prüft der Browser die Ursache und zeigt sie über der Konsole: HTTPS-Panel mit HTTP-Node, Node vom Browser aus nicht erreichbar (Firewall, DNS, Zertifikat, interne Adresse), Proxy-Fehler (502), veralteter Daemon, `panel_url` in `/etc/gsp/config.yml` passt nicht zu `APP_URL` oder der Proxy leitet keine WebSockets weiter (Apache: `upgrade=websocket` und `proxy_wstunnel`) |
| „Daemon veraltet“ oder „Der Daemon auf der Node ist veraltet“ | Daemon und Panel auf denselben Stand bringen (Abschnitt „Updates“)                                                                                                                                                                                                                                                                                                                                     |
| Node bleibt „Offline“                                         | [DAEMON.md, Fehlersuche](DAEMON.md#fehlersuche)                                                                                                                                                                                                                                                                                                                                                        |
