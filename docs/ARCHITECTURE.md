# Caracal – Architektur (Entwurf zur Freigabe)

Stand: 2026-12-08 · Status: **freigegeben**, Phase 1 abgeschlossen (Schritte 0–9 inkl. Nachträge zu Schritt 5 und 8), Phase 2 Schritt 10 (Backups) umgesetzt

Dieses Dokument hält alle Entscheidungen aus der Fragerunde fest und ist die verbindliche Grundlage
für den Aufbau.

---

## 1. Überblick

```
                    ┌────────────────────────── Panel-Host (Docker Compose) ──────────────────────────┐
 Browser ──HTTPS──► │ Caddy (TLS) ─► apps/panel (Next.js)  ◄──► MariaDB                               │
   │                │                 │  UI, Server Actions, REST /api/v1, Remote-API für Nodes        │
   │                │                 └──► Redis ◄── apps/worker (BullMQ: Telemetrie, Zeitpläne,      │
   │                │                                             Mails, Webhooks, Aufräumen)         │
   │                └──────────────────────────────────────┬────────────────────────────────────────┘
   │                                                       │ HTTPS + Node-Token (beide Richtungen)
   │  WSS / HTTPS mit kurzlebigem, vom Panel               ▼
   │  signiertem JWT (Konsole, Up-/Download)   ┌──── Node (Ubuntu, Docker ≥ 24, cgroups v2) ────┐
   └──────────────────────────────────────────►│ daemon (Go, eine Binary, systemd)             │
            SFTP (Port 2022) ─────────────────►│  REST :8443 · WebSocket · SFTP :2022          │
                                               │  Docker Engine API (Unix-Socket)              │
                                               │  /var/lib/gsp/volumes/<server-uuid>           │
                                               └───────────────────────────────────────────────┘
```

| Baustein      | Technik                                                                                      | Aufgabe                                                                               |
| ------------- | -------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| `apps/panel`  | Next.js 16 (App Router), TypeScript, Tailwind CSS 4, shadcn/ui (Radix), Prisma 7, Auth.js v5 | Oberfläche, Rechte, Datenhaltung, öffentliche REST-API, Remote-API für Nodes          |
| `apps/worker` | Node.js/TypeScript, BullMQ                                                                   | Telemetrie-Historie, Zeitpläne, Mails, Discord-Webhooks, Log- und Metrik-Aufräumen    |
| `daemon/`     | Go 1.26, Moby-Client, `gorilla/websocket`, `pkg/sftp`                                        | Container-Lifecycle, Ressourcenlimits, Konsole, Dateien, SFTP, Backups, Konsolen-Logs |
| Datenbank     | MariaDB 11                                                                                   | Gesamter Zustand des Panels                                                           |
| Redis         | Redis 7                                                                                      | Queues, Rate-Limits, Pub/Sub, kurzlebige Caches                                       |

## 2. Repository-Aufbau (pnpm + Turborepo)

```
apps/
  panel/            Next.js
    src/app/        (auth)/, (dashboard)/server/[id]/…, admin/…, api/v1/…, api/remote/…
    src/components/ ui/ (shadcn, an Tokens angepasst), layout/, server/, admin/, files/, console/
    src/server/     Domänenlogik (services/, permissions/, daemon-client/), nur serverseitig
    src/lib/        geteilte Helfer ohne Seiteneffekte
  worker/           BullMQ-Jobs
packages/
  db/               Prisma-Schema, Migrationen, Seed (Standard-Eggs, Root-Admin)
  shared/           Zod-Schemas, Typen, Rechte-Konstanten, gemeinsam für Panel und Worker
  daemon-api/       TypeScript-Typen der Daemon-API (aus OpenAPI des Daemons generiert)
  config/           tsconfig-, eslint- und tailwind-Basis
daemon/             Go-Modul (cmd/gsp-daemon, internal/{api,config,docker,host,metrics,version}; später server,files,sftp,backup,logs)
deploy/             docker-compose.yml, Caddyfile; daemon/ mit install-daemon.sh und systemd-Unit
docs/               Architektur, API, Betrieb
```

Trennung von Logik und UI: Seiten und Komponenten rufen nur Funktionen aus `src/server/services`
auf. Jede Service-Funktion prüft Rechte selbst und validiert Eingaben mit Zod; Server Actions und
REST-Routen sind nur dünne Hüllen darum.

## 3. Design-System

Übernommen aus `Gmod-Gamemode/WebPanelV2` (`DESIGN.md`, `globals.css`, `tailwind.config.ts`), die
selbst dem DRM-Panel folgen. **Änderung: Indigo wird zum Orange des Caracal-Logos.**

| Token                                        | Wert                                          | Verwendung                                       |
| -------------------------------------------- | --------------------------------------------- | ------------------------------------------------ |
| `bg`                                         | `#0c0d10`                                     | Seite                                            |
| `panel`                                      | `#14161b`                                     | Karten                                           |
| `sunken`                                     | `#101216`                                     | Eingabefelder, Konsole                           |
| `overlay`                                    | `#1a1d23`                                     | Menüs, Dialoge                                   |
| `line` / `line-strong`                       | `#23272f` / `#30353f`                         | Haarlinien                                       |
| `fg` / `fg-muted` / `fg-faint`               | `#ececf0` / `#a3a8b3` / `#868c96`             | Text (alle ≥ 4,5:1)                              |
| **`accent`**                                 | **`#f2a36b`**                                 | Links, aktive Symbole, Graph-Linie               |
| **`accent-fill`**                            | **`#e8843f`**                                 | Primärknöpfe, Fortschritt (dunkle Schrift ≈ 7:1) |
| `positive` / `negative` / `warning` / `info` | `#3fcf8e` / `#f0616d` / `#f5d04a` / `#5aa9ff` | Nur für Status                                   |

- **Schrift:** Inter 400/500/600 für alles, JetBrains Mono für IDs, IP:Port, Zahlen und die Konsole.
  Typo-Skala 11/12/13/14/16/18/22/28 px.
- **Radien:** 7 px für Knöpfe und Felder, 10 px für Karten und Dialoge, 5 px für Zähler.
- **Regeln:** flache Flächen, kein Glas, keine Verläufe. Pro Bereich genau ein gefüllter
  Akzent-Knopf. Status-Farben nur für Status. Satzanfang groß, außer bei den kleinen
  Abschnittslabels in der Seitenleiste.
- **Layout:** feste Seitenleiste (248 px, einklappbar) mit Abschnitten, Inhaltsbreite max. 1280 px.
  Die Server-Ansicht hat Tabs (Konsole, Dateien, Datenbanken, Zeitpläne, Benutzer, Backups,
  Netzwerk, Startparameter, Einstellungen, Aktivität, Logs).
- **shadcn/ui:** Die Komponenten werden in `components/ui` erzeugt und auf diese Tokens umgestellt
  (`bg-panel`, `border-line`, `bg-accent-fill`).
- **Themes:** Dark ist Standard. Alle Farben laufen über CSS-Variablen, ein Light-Theme ist nur ein
  zweiter Variablensatz (`data-theme`).
- **i18n:** `next-intl` mit Deutsch (Standard) und Englisch. Panel-Name und Logo sind Einstellungen,
  keine fest eingebauten Texte.

## 4. Datenmodell (Prisma, MariaDB)

Alle IDs sind `cuid2`. Server bekommen zusätzlich eine `uuid` (Name von Container und Volume) und
einen 8-stelligen `shortId` für URLs.

**Identität & Zugriff**

- `User`: email, passwordHash (argon2id), name, avatar, locale, totpSecret (verschlüsselt),
  rootAdmin, adminRoleId?, quota (Felder für Self-Service-Kontingent), createdAt.
- `Account`, `Session`, `VerificationToken`: Auth.js-Adapter. Discord läuft über `Account`.
- `RecoveryCode`: Hash, usedAt.
- `AdminRole`: Name, `permissions Json` (z. B. `nodes.manage`, `eggs.manage`, `users.manage`,
  `servers.manage`, `settings.manage`).
- `ApiKey`: userId, prefix, hash, scopes Json, allowedIps, lastUsedAt, expiresAt.
- `Setting`: Schlüssel/Wert, z. B. Registrierungsmodus `open | invite | closed`, Pflicht zur
  E-Mail-Verifizierung, Panel-Name, Logo, SMTP-Daten (verschlüsselt).
- `Invite`: Code, E-Mail, erstellt von, gültig bis.

**Infrastruktur**

- `Location`: short, description.
- `Node`: name, locationId, fqdn, scheme, daemonPort, sftpPort, memory/disk und Überbuchung in %,
  tokenId plus verschlüsselter Token, maintenance, lastSeenAt.
- `Allocation`: nodeId, ip, ipAlias, port, serverId?, notes. Eindeutig auf (nodeId, ip, port).
- `NodeMetric`: Zeitreihe mit nodeId, ts, cpu, memUsed, diskUsed, netRx, netTx, Auflösung.

**Templates**

- `Nest`: Gruppe, z. B. „Source Engine“ oder „Minecraft“.
- `Egg`: nestId, name, dockerImages Json, startup, stopCommand, configFiles Json,
  startupDetection Json, installScript, installContainer, installEntrypoint, features, fileDenylist,
  configLogs, updateUrl, forceOutgoingIp (Pterodactyl/Pelican-Kompatibilität).
- `EggVariable`: envName, default, userViewable, userEditable, rules (Laravel-Regeln als Text, z. B.
  `required|integer|between:1,100`).

**Server**

- `Server`: uuid, shortId, name, description, ownerId, nodeId, eggId, image, startup, status
  (`installing | install_failed | suspended | restoring | transferring | importing | null`),
  Limits (memory, swap, disk, io, cpu %, threads, oomKiller), featureLimits (databases,
  allocations, backups), primaryAllocationId, crashRestart (an/aus, maximale Anzahl, Backoff),
  logRetentionDays.
- `ServerVariable`: serverId, variableId, value.
- `Subuser`: serverId, userId, `permissions Json`.
- `ServerMetric`: Zeitreihe mit serverId, ts, cpu, mem, disk, netRx, netTx.
- `ActivityLog`: actorId?, apiKeyId?, serverId?, event (`server:power.start`, `files:write` …),
  properties Json, ip, ts.

**Phase 2**

- `BackupTarget`: Name, Typ (`local | s3 | onedrive | gdrive | dropbox | sftp`), verschlüsselte
  Zugangsdaten, Standard-Ziel ja/nein, Aufbewahrung (Anzahl bzw. Tage). Global vom Admin angelegt.
- `Backup`: serverId, targetId, uuid, name, ignoredFiles, checksum, bytes, locked, completedAt.
- `Schedule` und `Task`: Cron-Ausdruck, aktiv, nur wenn online; Aufgaben (Befehl, Power, Backup)
  mit Verzögerung und Reihenfolge.
- `DatabaseHost` und `ServerDatabase`: MySQL/MariaDB-Hosts, Datenbank und Benutzer pro Server.
- `ServerTransfer`: oldNode, newNode, alte und neue Allocations, Status.
- `NotificationTarget`: Discord-Webhook pro Server oder global (verschlüsselt), abonnierte Ereignisse,
  Sprache; `NotificationDelivery` ist der Ausgang mit Wiederholungen (Abschnitt 31).
- `Plan`, `Subscription`, `Payment`: Billing (Stripe, PayPal), standardmäßig abgeschaltet.

**Zeitreihen:** Rohwerte alle 10 s für 1 h, Minutenmittel für 24 h, 15-Minuten-Mittel für 7 Tage.
Das Verdichten macht der Worker.

## 5. Rechtesystem

**Global:**

- `rootAdmin` darf alles.
- `AdminRole` verteilt Admin-Rechte im Einzelnen.
- Das Recht `servers.create.self` erlaubt Self-Service-Erstellung innerhalb des `User.quota`
  (Arbeitsspeicher, Disk, CPU, Anzahl Server, erlaubte Eggs und Locations).

**Pro Server:**

- Der Owner hat implizit alles.
- Sub-User haben eine explizite Liste. Die Konstanten liegen in `packages/shared/permissions.ts`:

| Gruppe       | Rechte                                                                  |
| ------------ | ----------------------------------------------------------------------- |
| `control`    | `console.read`, `console.write`, `start`, `stop`, `restart`, `kill`     |
| `user`       | `create`, `read`, `update`, `delete`                                    |
| `file`       | `read`, `read-content`, `create`, `update`, `delete`, `archive`, `sftp` |
| `backup`     | `create`, `read`, `delete`, `download`, `restore`                       |
| `allocation` | `read`, `create`, `update`, `delete`                                    |
| `startup`    | `read`, `update`, `docker-image`                                        |
| `database`   | `create`, `read`, `update`, `delete`, `view-password`                   |
| `schedule`   | `create`, `read`, `update`, `delete`                                    |
| `settings`   | `rename`, `reinstall`                                                   |
| `activity`   | `read`                                                                  |
| `logs`       | `read`, `download`                                                      |

- Ein Sub-User kann nur Rechte vergeben, die er selbst hat.
- **API-Keys** tragen Scopes aus derselben Liste plus `admin.*`. Die wirksamen Rechte sind die
  Schnittmenge aus Key-Scopes und Nutzerrechten.
- **Daemon-JWTs** enthalten genau die Rechte, die für die Sitzung gelten. Der Daemon prüft sie pro
  Nachricht, z. B. `console.write` für die Eingabe.

## 6. Authentifizierung

- **Auth.js v5:**
  - Provider: Credentials (E-Mail + Passwort, argon2id) und Discord.
  - Sessions in der Datenbank. Bei Credentials-Logins schreiben wir die Session selbst, damit auch
    hier Datenbank-Sessions gelten.
- **Discord:** Man kann sich direkt per Discord anmelden; dann wird ein Konto angelegt, wenn der
  Registrierungsmodus das erlaubt. Ein bestehendes Konto lässt sich in den Kontoeinstellungen mit
  Discord verknüpfen und wieder trennen. Das Trennen ist nur möglich, solange eine andere
  Anmeldemethode bleibt.
- **Registrierung** wird im Admin-Bereich umgeschaltet: offen, nur mit Einladung oder geschlossen.
  E-Mail-Verifizierung ist optional Pflicht.
- **2FA:** TOTP mit 10 Recovery-Codes. Admins können 2FA für alle Admins erzwingen.
- **Sessions:** Passwort-Reset per Mail; Liste der aktiven Sessions mit Abmelden einzeln oder überall.
- **Schutz:**
  - Rate-Limits über Redis für Login, Reset und 2FA.
  - CSRF-Schutz übernehmen Auth.js und Server Actions.
  - Sicherheitsheader (CSP, HSTS) setzt Caddy bzw. Next-Middleware.

## 7. Kommunikation Panel ⇄ Daemon

**Node einrichten**

1. Ein Admin legt die Node an. Das Panel erzeugt `tokenId` und `token` (32 Byte) und zeigt die fertige
   `/etc/gsp/config.yml` an.
2. `deploy/daemon/install-daemon.sh` installiert Binary und systemd-Unit; die Konfiguration wird aus dem
   Panel kopiert (Anleitung: [`docs/DAEMON.md`](DAEMON.md)). TLS übernimmt entweder ein Reverse-Proxy
   (Caddy auf demselben Host, Daemon lauscht auf `127.0.0.1:8443`) oder der Daemon selbst per ACME
   (`autocert`, HTTP-01 auf Port 80).
3. Der Worker fragt den Daemon jede Minute ab; ab Schritt 5 lädt der Daemon beim Start zusätzlich alle
   Server-Konfigurationen vom Panel.

**Authentifizierung**

| Richtung                         | Verfahren                                                                                                                                                                                                                                                                                                                                                                                                              |
| -------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Panel → Daemon                   | `Authorization: Bearer <tokenId>.<token>`, Vergleich in konstanter Zeit                                                                                                                                                                                                                                                                                                                                                |
| Daemon → Panel (`/api/remote/*`) | derselbe Node-Token                                                                                                                                                                                                                                                                                                                                                                                                    |
| Browser → Daemon                 | JWT mit **Ed25519**, signiert mit dem Panel-Private-Key. Der Daemon kennt nur den Public Key, ein kompromittierter Daemon kann also keine Tokens fälschen. Claims: `sub` (User), `server_uuid`, `permissions`, `jti`, `exp` = 10 min. Der Browser erneuert das Token über die WS-Nachricht `auth`, sobald `token expiring` kommt. Gesperrte JTIs (Rechte entzogen, Sub-User entfernt) schickt das Panel an den Daemon. |
| Up- und Downloads                | eigenes Einmal-JWT mit Pfad, Ablauf nach 15 min                                                                                                                                                                                                                                                                                                                                                                        |
| SFTP                             | Benutzer `<username>.<shortId>`. Der Daemon prüft Passwort oder SSH-Key über `/api/remote/sftp/auth`; das Panel antwortet mit den Rechten.                                                                                                                                                                                                                                                                             |

**Daemon-REST (Auswahl):**

- System: `GET /api/system`
- Server anlegen, ändern, löschen: `POST /api/servers`, `PATCH|DELETE /api/servers/{uuid}`
- Server-Aktionen: `POST /api/servers/{uuid}/power|reinstall|commands|sync`
- Dateien: `/api/servers/{uuid}/files/{list,contents,write,rename,copy,delete,create-folder,compress,decompress,chmod,pull}`
- Backups: `/backups`
- Konsolen-Logs: `/logs`
- Transfers: `POST /api/transfers`

**WebSocket** `wss://node:8443/api/servers/{uuid}/ws`

- Browser → Daemon: `auth`, `send command`, `set state`, `send logs`, `send stats`
- Daemon → Browser: `console output`, `install output`, `status`, `stats` (jede Sekunde),
  `token expiring`, `daemon error`

## 8. Server-Lifecycle

1. **Erstellen:**
   1. Das Panel prüft Kontingent und Rechte und reserviert Allocations in einer Transaktion.
   2. Es sendet die Konfiguration an den Daemon.
   3. Der Daemon legt das Volume an und startet den Installer-Container (Egg-Skript, Image
      `installContainer`) auf dasselbe Volume.
   4. Das Install-Log streamt live. Am Ende meldet der Daemon `install success|failed` an das Panel.
2. **Power:**
   - `start`: Startparameter rendern, Konfigurationsdateien des Eggs patchen (`configFiles`:
     properties, ini, json, yaml) und den Container erstellen.
   - `stop`: Stop-Befehl des Eggs, nach Timeout SIGTERM.
   - `restart`: stop, dann start.
   - `kill`: SIGKILL.
   - „Online“ heißt: Die Ausgabe trifft auf `startupDetection`.
3. **Neu installieren:** Server stoppen, dann das Install-Skript erneut ausführen. Dateien bleiben
   erhalten, wie beim Vorbild.
4. **Absturz-Neustart:** Ein Exit ≠ 0 ohne vorherigen Stop-Befehl gilt als Crash. Der Daemon
   startet den Server nach Backoff (10 s, 30 s, 60 s) bis zu N-mal in 10 min neu. Danach bleibt er
   aus, und es gibt einen Activity-Eintrag und eine optionale Discord-Nachricht.
5. **Container-Härtung:**
   - Container-User `container` (UID 988), `no-new-privileges`, `cap-drop ALL`, PID-Limit 512.
   - Read-only-Rootfs, beschreibbar sind nur `/home/container` und ein tmpfs `/tmp`.
   - Eigenes Bridge-Netz pro Node, Ports nur auf die zugewiesene IP:Port (TCP und UDP).
   - Limits: Memory und Swap, `NanoCPUs` oder CPU-Quota, `BlkioWeight`, optionales Pinning auf
     Threads.
6. **Disk (soft):**
   - Der Daemon misst die Volume-Größe alle 60 s und nach jedem Schreiben über den Dateimanager
     oder SFTP.
   - Bei Überschreitung sperrt er Schreibzugriffe und Start; ein laufender Server wird mit Warnung
     in der Konsole gestoppt.
   - XFS-Projektquotas lassen sich später als Option einbauen.

## 9. Konsole, Konsolen-Logs, Telemetrie

- **Konsole:**
  - Ablauf: `xterm.js` (mit fit-, search- und weblinks-Addon) ⇄ WSS ⇄ Daemon ⇄ Docker attach
    (stdin/stdout).
  - Beim Verbinden kommen die letzten 500 Zeilen.
  - Befehlsverlauf: ↑/↓ im Browser, gespeichert in `localStorage` pro Server.
  - Eingaben laufen per stdin, ohne RCON.
- **Konsolen-Logs (dauerhaft):**
  - Der Daemon schreibt die gesamte Ausgabe inklusive Install-Log und Power-Ereignissen mit
    Zeitstempel in tägliche Dateien: `/var/lib/gsp/logs/<uuid>/console-YYYY-MM-DD.log`. Ab dem
    Folgetag werden sie gzip-komprimiert.
  - Aufbewahrung pro Server (Standard 14 Tage).
  - Im Panel: Tab **Logs** mit Datumsauswahl, Volltextsuche (der Daemon durchsucht die Dateien
    serverseitig), Sprung zum Absturz und Download. Rechte: `logs.read` und `logs.download`.
- **Telemetrie:**
  - Live: `stats` jede Sekunde über den WebSocket für Server-Graphen (CPU, RAM, Netz, Disk).
  - Historisch: Der Daemon puffert Minutenwerte, der Worker holt sie alle 60 s
    (`GET /api/metrics?since=`) und verdichtet sie.
  - Node-Telemetrie (CPU, RAM, Disk, Netz, Docker-Status) läuft genauso und erscheint in der
    Node-Übersicht des Admins.
  - Graphen mit Recharts, Zeiträume 1 h / 24 h / 7 Tage.

## 10. Dateimanager

- **Path-Traversal-Schutz im Daemon:**
  - Alle Operationen laufen über `os.Root`; Pfade mit `..` oder Symlinks, die aus dem Volume
    zeigen, werden abgelehnt (Details in Abschnitt 23).
  - Die `fileDenylist` des Eggs gilt auch hier.
- **UI:**
  - Brotkrumen-Navigation, Mehrfachauswahl und Drag-and-Drop.
  - Kontextmenü: Umbenennen, Verschieben, Kopieren, Löschen, chmod, Archivieren, Entpacken,
    Herunterladen.
  - Neue Dateien und Ordner anlegen; Datei per URL ins Volume laden (`pull`, mit SSRF-Sperre gegen
    private Netze).
- **Upload:** in Chunks zu 8 MB, fortsetzbar über Upload-ID, bis 5 GB; die Grenze ist einstellbar.
- **Archive:** ZIP und tar.gz packen und entpacken. Beim Entpacken prüft der Daemon jeden Eintrag
  auf Traversal, Symlinks und Zip-Bomben (Gesamtgröße gegen das Disk-Limit).
- **Editor:** CodeMirror 6 (wie im Egg-Editor, ohne externes CDN); Sprache nach Dateiendung (Lua, JSON, YAML, properties, cfg).
  Bis 5 MB im Editor, Speichern mit Strg+S.
- **SFTP** auf Port 2022, siehe Abschnitt 7.

## 11. Eggs

- Import und Export im Pterodactyl-Format (`PTDL_v2`) und im Pelican-Format.
- Mitgelieferte, getestete Eggs: **Garry's Mod**, **Minecraft (Paper, Vanilla)** und
  **FiveM (txAdmin)**.
- Egg-Editor im Admin-Bereich für Docker-Images, Startparameter, Variablen mit Regeln,
  Install-Skript (CodeMirror) und Konfigurationsdateien.

## 12. Phasen

**Phase 1 – Kern**

0. Monorepo, Tooling, CI (GitHub Actions: Lint, Typecheck, Vitest, `go test`, Build),
   Design-System, Prisma-Schema, Seed.
1. Auth: E-Mail/Passwort, Discord, Verknüpfen, 2FA, Reset, Registrierungsmodus, Sessions,
   Admin-Rollen.
2. Locations, Nodes, Allocation-Pools (Bereiche wie `25565-25600` hinzufügen), Node-Telemetrie.
3. Daemon-Grundgerüst: Konfiguration, TLS, Auth, Docker-Anbindung, Boot-Sync, Installer.
4. Eggs: Editor, Import und Export, Standard-Eggs.
5. Server-Lifecycle, Limits, Härtung, Absturz-Neustart, Sub-User, API-Keys. Sub-User-Verwaltung und
   API-Keys mit REST-API wurden nach Schritt 9 nachgereicht (Abschnitt 26).
6. Konsole, Konsolen-Logs, Live- und historische Graphen.
7. Dateimanager und SFTP.
8. Activity-Log, Härtung, Playwright-E2E, Deployment-Paket, Betriebsdoku (nachgereicht: Apache als
   Reverse-Proxy statt Caddy).
9. **Pelican-Import** (siehe Abschnitt 15). Damit endet Phase 1: Die vier Server laufen im neuen
   Panel.

**Phase 2 – Erweiterungen**

10. Backups mit einstellbaren Zielen (siehe Abschnitt 14 und 27), Wiederherstellen, Sperren. ✔
11. Zeitpläne und Tasks (siehe Abschnitt 28). ✔
12. Datenbank-Hosts und Datenbanken pro Server (siehe Abschnitt 29). ✔
13. Server-Transfer zwischen Nodes (siehe Abschnitt 30). ✔
14. Benachrichtigungen per Discord-Webhook (siehe Abschnitt 31). ✔

**Phase 3 – optional, erst bei Bedarf**

15. Billing: Pakete, Stripe und PayPal, automatische Server-Erstellung nach Zahlung, Laufzeiten,
    Sperre und Löschung bei Nichtzahlung. Hinter dem Feature-Schalter `billing.enabled`, standardmäßig
    aus. Das Datenmodell wird so vorbereitet, dass nichts umgebaut werden muss.

Jeder Schritt ist ein lauffähiger, getesteter Commit auf dem Arbeits-Branch.

## 13. Deployment

- **Panel:** `deploy/docker-compose.yml` mit `panel`, `worker`, `mariadb`, `redis` und `caddy`.
  Caddy holt das TLS-Zertifikat für die Panel-Domain automatisch. Migrationen laufen beim Start
  (`prisma migrate deploy`).
- **Node:** ein Einzeiler-Installer.
  - Installiert Docker, falls es fehlt.
  - Legt den Benutzer `gsp` an (UID 988), die Verzeichnisse unter `/var/lib/gsp` und eine
    systemd-Unit.
  - Firewall-Hinweise für 8443 (Daemon), 2022 (SFTP) und die Allocation-Bereiche.
- **Panel und Node auf demselben Server** funktioniert: Caddy belegt 80/443, der Daemon 8443.
- **Updates:** Das Panel zeigt neue Daemon-Versionen an. `gsp-daemon update` lädt eine signierte
  Binary und prüft die SHA-256-Prüfsumme.

## 14. Backups, Mail

**Backup-Ziele** legt der Admin im Panel an. Ein Server-Backup geht an das Standard-Ziel oder an ein
gewähltes Ziel.

| Typ                                   | Umsetzung                                                                                              |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| Lokal                                 | `/var/lib/gsp/backups/<uuid>.tar.gz` auf der Node                                                      |
| S3-kompatibel                         | Hetzner, Backblaze B2, MinIO, AWS; Multipart-Upload direkt aus dem Daemon                              |
| OneDrive, Google Drive, Dropbox, SFTP | über die **rclone-Bibliothek**, die in den Go-Daemon eingebaut ist. Keine Zusatzsoftware auf dem Host. |

- **Verbindung zu OneDrive:** Im Panel auf „Mit Microsoft verbinden“ klicken; das Panel führt den
  OAuth-Login durch und speichert das Token verschlüsselt. Dafür braucht es einmalig eine kostenlose
  App-Registrierung in Microsoft Entra (Client-ID und Secret). Schritt-für-Schritt-Anleitung (auch für
  Google Drive, Dropbox, S3 und SFTP): [`docs/BACKUPS.md`](BACKUPS.md).
- **Ablauf eines Backups:** Der Daemon packt den Server-Ordner als tar.gz und streamt ihn direkt zum
  Ziel, ohne Zwischenkopie bei Cloud-Zielen. Danach meldet er Prüfsumme und Größe ans Panel.
- **Wiederherstellen** läuft in umgekehrter Richtung. Es gibt eine Aufbewahrungsregel pro Ziel und
  pro Server und die Grenze `featureLimits.backups`.

**Mail:**

- Das Panel funktioniert **auch ganz ohne SMTP**:
  - Die E-Mail-Verifizierung ist dann aus.
  - Passwort-Resets setzt ein Admin im Panel (Einmal-Link zum Kopieren).
  - Discord-Login geht immer.
- Sobald SMTP-Daten eingetragen sind (Host, Port, TLS, Benutzer, Absender), werden Mails verschickt.
  Mit „Test-Mail senden“ lässt sich die Verbindung prüfen.
- **Empfehlung:** keinen eigenen Mailserver betreiben. Mails von Heim- oder Server-IPs landen oft im
  Spam; man braucht PTR-, SPF-, DKIM- und DMARC-Einträge, und viele Anbieter sperren Port 25.
  Einfacher ist das SMTP-Postfach des Domain-Anbieters oder ein kostenloser Versanddienst (z. B.
  Brevo, 300 Mails pro Tag). Beides wird im Panel nur eingetragen.

## 15. Pelican-Import

Ziel: Die vier bestehenden Server ziehen auf denselben Host um, ohne Dateien zu verlieren und mit
denselben Spiel-Ports.

1. **Lesen:**
   - Admin → Import → Pelican-URL und Application-API-Key eingeben.
   - Das Panel liest über die Pelican-API Nutzer, Nodes, Allocations, Eggs (inkl. Variablen) und
     Server mit Limits, Startparametern und Sub-Usern.
2. **Vorschau:**
   - Eine Tabelle zeigt, was übernommen wird.
   - Eggs werden mit den mitgelieferten zusammengeführt oder 1:1 übernommen.
   - Nutzer werden per E-Mail zugeordnet. Pelican-Passwörter (bcrypt) werden übernommen und beim
     ersten Login auf argon2id umgestellt.
3. **Übernehmen:** Das Panel legt alle Datensätze an; die Server haben den Status `importing`.
4. **Dateien:**
   - Für jeden Server wird der Pelican-Container gestoppt (abweichend: der Admin stoppt ihn in Pelican,
     der Daemon prüft das, siehe §25) und der Umzug im Panel bestätigt.
   - Er **verschiebt** das Volume `/var/lib/pelican/volumes/<uuid>` nach `/var/lib/gsp/volumes/<uuid>`.
     Auf derselben Platte ist das sofort erledigt, ohne Kopie.
   - Danach setzt er die Besitzrechte neu.
   - Server-UUIDs bleiben gleich.
5. **Umschalten:** Der Server startet im neuen Panel auf denselben Ports. Ein Rückweg bleibt möglich,
   solange Pelican installiert ist („Zurück zu Pelican“ verschiebt das Volume zurück).
6. **Abschalten:** Wenn alle vier laufen, werden Wings und das Pelican-Panel deinstalliert. Erst
   dann bekommt der Daemon Port 2022 für SFTP; vorher nutzt er übergangsweise 2023.

**Port-Konflikte auf dem gemeinsamen Host:**

- Wings nutzt 8080 und 2022, unser Daemon 8443 und 2023 (später 2022).
- Wenn das Pelican-Panel per nginx auf 80/443 läuft, übernimmt Caddy beide Domains. Pelican bleibt
  dann bis zum Ende des Umzugs hinter Caddy erreichbar.

## 16. Adressen (lostevo.de)

Panel, Daemon und die vier Server laufen auf demselben Ubuntu-Host (64 GB RAM, i7 6. Gen., ≥ 500 GB).

| Adresse            | Zweck                           | Zeitraum                                                             |
| ------------------ | ------------------------------- | -------------------------------------------------------------------- |
| `panel.lostevo.de` | Pelican-Panel (bestehend)       | bis zum Ende des Umzugs                                              |
| `gsp.lostevo.de`   | neues Panel                     | während des Umzugs                                                   |
| `panel.lostevo.de` | neues Panel                     | nach dem Abschalten von Pelican (nur `APP_URL` und Caddyfile ändern) |
| `node1.lostevo.de` | Daemon (Konsole, Dateien, SFTP) | dauerhaft                                                            |

Alle drei Namen sind A-Records (bzw. AAAA) auf die IP des Hosts. Die DNS-Einträge werden erst für das
Deployment (Schritt 8) gebraucht; die Anleitung dazu steht dann in `docs/`.

## 17. Technische Festlegungen aus Schritt 0

- **Versionen:** Node.js 22, pnpm 10, Turborepo 2, Next.js 16, React 19, Tailwind CSS 4, Prisma 7 mit
  MariaDB-Treiberadapter, Zod 4, ESLint 9, TypeScript 5.9, Vitest, Go 1.26 (Daemon; von den aktuellen Moby- und x/crypto-Modulen vorausgesetzt).
- **Schriften** kommen aus npm (`@fontsource-variable/*`), damit Build und Betrieb keine Verbindung zu
  Google Fonts brauchen.
- **Eine `.env`** im Wurzelverzeichnis für Panel, Worker und Prisma.
- **Workspace-Pakete** werden als TypeScript-Quellen eingebunden: Next transpiliert sie, der Worker wird
  mit tsup gebündelt.
- **Passwort-Hashing** (argon2id, Import von bcrypt) liegt in `@gsp/shared/password`, getrennt von
  `@gsp/shared/server`, damit Pakete ohne Login-Funktion kein natives Modul laden.
- **Einstellungen** werden mit Zod geprüft. Ungültige oder fehlende Felder fallen auf Standardwerte
  zurück; ohne Datenbank laufen Layout, Fehlerseiten und Systemstatus mit Standardwerten weiter.

## 18. Festlegungen aus Schritt 2 (Nodes und Telemetrie)

- **Daemon-Konfiguration** `/etc/gsp/config.yml` erzeugt das Panel unter **Nodes → Node → Konfiguration**
  (`apps/panel/src/server/services/node-config.ts`). Alle Zeichenketten stehen in Anführungszeichen,
  damit YAML-1.1-Parser `off` nicht als Boolean lesen:

  ```yaml
  uuid: "…"
  token_id: "…" # 16 Zeichen, im Klartext in der Datenbank
  token: "…" # 32 Byte, in der Datenbank mit APP_KEY verschlüsselt
  panel_url: "https://gsp.lostevo.de"
  api:
    host: "0.0.0.0"
    port: 8443
    upload_limit_mb: 5120
    tls:
      mode: "acme" # "acme" bei HTTPS ohne Proxy, sonst "off"
      domain: "node1.lostevo.de" # nur bei "acme"
  sftp:
    port: 2022
  system:
    data_directory: "/var/lib/gsp"
  ```

  „Token zurücksetzen“ erzeugt einen neuen Token; der alte gilt sofort nicht mehr.

- **Telemetrie-Vertrag** (`packages/shared/src/daemon/protocol.ts`, `DAEMON_API_VERSION = 1`, Antworten werden
  mit Zod geprüft):
  - `GET /api/system`: Version, API-Version, Betriebssystem, Kernel, Architektur, CPU-Modell und Threads,
    RAM und Disk gesamt, Laufzeit sowie Docker-Version, -Status und Containerzahlen.
  - `GET /api/metrics?since=<ISO>`: `{ intervalSeconds: 60, samples: [...] }` mit höchstens 1440 Minutenwerten
    (24 h Puffer im Daemon). Ein Wert: `ts`, `cpu` (0–100), `memUsed`/`memTotal`, `diskUsed`/`diskTotal`
    in Byte sowie `netRx`/`netTx` in Byte **pro Intervall**.
- **Worker:** Queue `telemetry`, Job `poll-nodes` jede Minute. Er holt alle Werte seit dem letzten
  gespeicherten Zeitstempel, setzt `lastSeenAt` und `daemonVersion` und speichert MINUTE-Zeilen. Der
  stündliche Job `compact-metrics` (Queue `maintenance`) fasst MINUTE-Zeilen älter als 24 h zu
  Viertelstunden (QUARTER) zusammen: Mittelwert für CPU, RAM und Disk, Summe für Netzwerk. QUARTER-Zeilen
  werden nach 7 Tagen gelöscht.
- **Status:** Eine Node gilt als offline, wenn sie sich 3 Minuten nicht gemeldet hat (`NODE_OFFLINE_AFTER_MS`).
- **Graphen:** 1 h und 24 h aus Minutenwerten (Raster 1 bzw. 5 min), 7 Tage im 30-min-Raster aus
  Viertelstunden- und Minutenwerten. Lücken bleiben sichtbar. Netzwerk wird als Byte/s dargestellt.
  Farben: `--chart-1` für Einzelreihen, `--chart-rx`/`--chart-tx` für Netzwerk, gegen die Kartenfläche
  auf Kontrast und Farbfehlsichtigkeit geprüft.
- **Allocations:** Ports 1024–65535, höchstens 1000 pro Eingabe, Bereiche und Listen
  (`25565-25600, 27015`). Doppelte IP/Port-Kombinationen werden übersprungen; löschen lassen sich nur
  Allocations ohne Server.
- **Kapazität:** vergebbar = Größe × (1 + Überbuchung/100). Negative Werte halten eine Reserve frei.

## 19. Festlegungen aus Schritt 3 (Daemon-Grundgerüst)

- **Aufbau:** `cmd/gsp-daemon` (Befehle `run`, `check-config`, `version`), `internal/config` (YAML mit
  `KnownFields`, sammelt alle Fehler), `internal/host` (`/proc`, `statfs`, `uname`; Pfade für Tests
  austauschbar), `internal/metrics` (Messung zu jeder vollen Minute, Ringpuffer mit 1440 Werten),
  `internal/docker` (Moby-Client mit Aushandeln der API-Version), `internal/api` (HTTP-Server).
- **Statische Binary** (`CGO_ENABLED=0`), Version per `-ldflags`; die CI baut sie bei jedem Lauf und
  stellt sie als Artefakt bereit.
- **Messwerte:** CPU aus der Differenz von `/proc/stat` (iowait zählt als Leerlauf), RAM als
  `MemTotal − MemAvailable`, Disk über `statfs` des Datenverzeichnisses, Netzwerk als Summe der
  physischen Schnittstellen (Docker-Bridges, veth und Tunnel zählen nicht, sonst doppelt). Zähler, die
  zurückspringen, ergeben 0 statt riesiger Werte. Der Puffer wird alle 10 Minuten und beim Beenden in
  `/var/lib/gsp/metrics.json` gespeichert.
- **Vertragstest:** Der Go-Test schreibt die echten Antworten nach `daemon/testdata/contract`;
  `packages/shared/src/daemon/contract.test.ts` prüft dieselben Dateien mit den Zod-Schemas. Die CI
  bricht ab, wenn die Dateien nicht zum Code passen oder ein Schema sie ablehnt.
- **Protokoll:** JSON über `slog` auf stdout (journald). Erfolgreiche Anfragen nur auf Debug-Ebene, da der
  Worker jede Minute abfragt; abgelehnte Tokens als Warnung mit Absenderadresse (hinter einem lokalen
  Proxy aus `X-Forwarded-For`).
- **systemd:** läuft als root (Docker-Socket, später Dateien der Game-Server), mit `NoNewPrivileges`,
  `ProtectSystem=full`, `ProtectHome` und `PrivateTmp`; `check-config` vor jedem Start.

## 20. Festlegungen aus Schritt 4 (Eggs)

- **Internes Format:** `EggDefinition` in `packages/shared/src/eggs` mit den Grenzen der Datenbank.
  Import (`parseEggFile`) liest `PTDL_v1`, `PTDL_v2` und `PLCN_v*`: `images` (v1) und
  `startup_commands` (Pelican) werden übernommen, `config.*` als JSON-Text oder Objekt, Regeln als
  Text oder Liste, Flags auch als 0/1. Install-Skripte verlieren dabei Windows-Zeilenenden.
- **Export:** wahlweise `PTDL_v2` (config als JSON-Text) oder Pelican `PLCN_v2` (config als Objekte,
  Regeln als Liste, mit UUID). Die Server Action liefert den Text, der Browser speichert ihn als Datei.
- **Reservierte Variablen:** `SERVER_MEMORY`, `SERVER_IP`, `SERVER_PORT`, `ENV`, `HOME`, `USER`,
  `STARTUP`, `SERVER_UUID`, `UUID` und alles mit `P_SERVER_` setzt der Daemon; Eggs dürfen sie nicht
  definieren.
- **Regeln:** eigener Validator für die Laravel-Regeln, die Eggs tatsächlich nutzen (required, nullable,
  string, integer, numeric, boolean, alpha*, min/max/between/size, digits, in/not_in, regex/not_regex,
  url, ip, email, starts_with/ends_with, uuid). PHP-Regex wird in JavaScript-Regex übersetzt.
  Unbekannte Regeln werden beim Speichern abgelehnt und beim Import gemeldet, nicht stillschweigend
  ignoriert.
- **Import als Aktualisierung:** Variablen werden über den Umgebungsnamen zugeordnet; bestehende
  behalten ihre ID und damit die Werte der Server, fehlende werden gelöscht. Ein Import mit bereits
  vorhandener UUID legt kein Duplikat an, sondern verweist auf „Aus Datei aktualisieren“.
- **Löschen:** Nests nur ohne Eggs, Eggs nur ohne Server und Tarife.
- **Editor:** CodeMirror 6 statt Monaco, weil Monaco seine Dateien von einem externen CDN lädt (CSP,
  Offline-Betrieb). Shell- und JSON-Modus, JSON mit Syntaxprüfung beim Tippen.
- **Standard-Eggs** liegen als normale Egg-Dateien in `packages/db/eggs` (Pterodactyl-Format, auch
  in anderen Panels importierbar) und werden vom Seed über ihre UUID angelegt, falls sie fehlen.
  Bestehende Eggs ändert der Seed nicht. Ein Test prüft Regeln, Standardwerte, Platzhalter im
  Startbefehl und den Rundlauf Import → Export → Import.
- **Install-Skripte** prüfen Prüfsummen (Paper SHA-256, Mojang SHA-1), brechen bei Fehlern ab und
  überschreiben keine Konfigurationsdateien der Nutzer. Paper nutzt die PaperMC-API Fill v3, FiveM
  die Changelog-API von Cfx.re mit Kanal (recommended, latest, optional, critical).

## 21. Festlegungen aus Schritt 5 (Server-Lifecycle)

- **Vertrag:** Das Panel schickt die vollständige Konfiguration mit `PUT /api/servers/{uuid}`
  (`daemonServerConfigSchema` in `packages/shared`): Image, Startbefehl, Umgebung, Stoppart,
  Startmeldung, Konfigurationsdateien, Limits, Allocations, Install-Skript, Absturz-Neustart, Sperre.
  Startbefehl und Variablen werden erst im Container eingesetzt, nie in einer Shell des Daemons.
- **Anlegen:** In einer Transaktion werden Allocations nur reserviert, wenn sie noch frei sind
  (bedingtes Update), und die Kapazität der Node inklusive Überbuchung geprüft. Lehnt der Daemon
  `PUT` oder die Installation ab, wird der Server im Panel wieder entfernt.
- **Änderungen** (Ressourcen, Startparameter, Besitzer, Sperre) speichert das Panel zuerst und
  synchronisiert dann; ist die Node nicht erreichbar, holt der Daemon den Stand beim nächsten Start.
  Die Oberfläche weist darauf hin.
- **Remote-API für Nodes:** `GET /api/remote/servers` und `POST /api/remote/servers/{uuid}/install`
  mit dem Node-Token (konstante Laufzeit beim Vergleich). Ein Installationsergebnis überschreibt eine
  Sperre nicht.
- **Anzeige-Zustand:** Panel-Status (gesperrt, Installation, fehlgeschlagen …) hat Vorrang vor dem
  Power-Zustand des Daemons; antwortet die Node nicht, heißt der Zustand „Node nicht erreichbar“,
  antwortet sie unerwartet (Token, Version), zeigt die Oberfläche den konkreten Grund. Die Seite fragt
  alle 2 s ab, solange ein Übergang läuft, sonst alle 6 s.
- **Zugriff:** Besitzer haben alle Rechte, Admins mit `servers.manage` ebenso, mit `servers.read` nur
  lesend; Subuser bekommen ihre gespeicherten Rechte. Fremde Server liefern 404, nicht 403.
  Variablen, die das Egg verbirgt, sehen Nutzer nicht; nicht änderbare bleiben auch bei
  manipulierten Formularen unverändert.
- **Power-Steuerung im Daemon:** Zustandsmaschine pro Server; Container-Aufrufe laufen nie unter der
  Sperre. Stopp eskaliert Befehl → SIGTERM → SIGKILL; Absturz-Neustarts mit 10/30/60 s Pause.
- **Löschen:** Der Name muss zur Bestätigung eingegeben werden. Kennt die Node den Server nicht
  mehr, gilt er dort als gelöscht; ist sie nicht erreichbar, nur mit „Auch löschen, wenn die Node nicht
  erreichbar ist“.
- **Tests:** Go-Unit-Tests mit einer Fake-Runtime (`servertest`), ein Integrationstest mit echtem
  Docker (`make integration`) und ein Ende-zu-Ende-Test im Browser (Anlegen, Installation, Start,
  Config-Patch, Neustart, Nutzeransicht, Variablen, Kill, Ressourcen, Neuinstallation, Sperre,
  Löschen).

## 22. Festlegungen aus Schritt 6 (Konsole und Graphen)

- **Verbindung:**
  - Der Browser spricht direkt mit dem Daemon (`/api/servers/{uuid}/ws`).
  - Das Panel stellt nur Tickets aus (`POST /api/servers/{shortId}/websocket`):
    - prüft dabei Same-Origin, CSRF, Rechte und Sperre;
    - erlaubt höchstens 60 Tickets pro Minute und Nutzer;
    - antwortet bei fremden Servern mit 404 und bei gesperrten mit 409.
- **Token:**
  - JWT mit Ed25519, 10 Minuten gültig.
  - Der Schlüssel wird per HKDF-SHA256 aus `APP_KEY` abgeleitet (`gsp:daemon-jwt:v1`).
  - `kid` sind die ersten 16 Zeichen von base64url(SHA-256 des öffentlichen Schlüssels).
  - Claims: `iss`, `sub` (Nutzer), `aud` (Node), `server_uuid`, `permissions`, `jti`, `iat`, `exp`.
  - Erneuerung im laufenden Betrieb nach `token_expiring`. Der neue Token muss zu Nutzer und Server
    passen.
  - Bei einem Besitzerwechsel trennt `POST /api/servers/{uuid}/ws/revoke` die Konsolen des
    bisherigen Besitzers sofort (später auch beim Entfernen von Subusern).
- **Protokoll:**
  - Die Schemas liegen in `packages/shared/src/daemon/console.ts`: Nachrichten, Schließcodes,
    Fehlercodes und Rechte.
  - Go-Tests schreiben JSON-Beispiele nach `daemon/testdata/contract/`, die Vitest gegen die Schemas
    prüft (`ws-messages`, `server-logs`, `server-log-page`, `server-metrics`, `remote-activity`).
- **Aktivität:**
  - Konsolenbefehle meldet der Daemon gebündelt an `POST /api/remote/activity` (1–100 Ereignisse,
    höchstens 256 KiB).
  - Bei 400 oder 422 verwirft er den Stapel. Bei vorübergehenden Fehlern versucht er es erneut,
    mit begrenzter Warteschlange.
- **Oberfläche:**
  - xterm.js wird erst im Browser geladen.
  - Suche mit ↑/↓, Links nur `http(s)`.
  - Befehlsverlauf in `localStorage`, höchstens 100 Einträge pro Server.
  - Kacheln für CPU, RAM, Netzwerk und Laufzeit mit Sparkline der letzten 60 s.
  - Der Status reagiert auf `status`-Nachrichten. Solange die Konsole verbunden ist, fragt die Seite
    nur noch alle 30 s ab.
  - Gesperrte, gelöschte oder entzogene Konsolen zeigen einen Hinweis statt still neu zu verbinden.
- **Verlauf:**
  - Der Worker holt Server-Minutenwerte (`GET /api/metrics/servers?since=`) zusammen mit der
    Node-Telemetrie.
  - Er verdichtet sie wie bei den Nodes: Minuten 24 h, Viertelstunden 7 Tage.
  - Die Übersicht zeigt 1 h / 24 h / 7 Tage mit denselben Diagrammen wie die Node-Seite.
- **Logs-Tab:**
  - Datumsauswahl, Suche mit Markierung, Filter „Nur Systemzeilen“, Download über das Panel
    (`logs.download`).
  - Das Datum wird gegen `YYYY-MM-DD` geprüft, bevor es an die Node geht.
- **Tests:**
  - Go-Tests für WebSocket (Origin, Anmeldung, Ablauf, Erneuerung, Rechte, Rate-Limit, Entzug,
    Sperre, Löschen, Shutdown), Aktivitäts-Warteschlange und Logs.
  - Vitest für Token, Socket-Zustandsmaschine, Verlauf und Formatierung.
  - Ein Ende-zu-Ende-Test im Browser deckt ab:
    - Live-Ausgabe, Befehle, Suche und Kacheln;
    - Verlauf und Aktivitätsprotokoll;
    - Sicherheitsprüfungen;
    - Logs;
    - Sperre, Besitzerwechsel und Löschen.

## 23. Festlegungen aus Schritt 7 (Dateien und SFTP)

- **Dateisystem im Daemon** (`daemon/internal/files`):
  - Jede Operation läuft über `os.Root` (Go 1.26); damit sind `..` und Symlinks nach außen ausgeschlossen,
    ohne eigene Pfadprüfung mit `EvalSymlinks`.
  - Schreiben ist atomar (Temp-Datei + Rename, Rechte bleiben). Uploads werden relativ zum
    Datei-Deskriptor des Zielordners verschoben (`renameat`).
  - Die Sperrliste des Eggs (`fileDenylist`) geht mit der Server-Konfiguration an den Daemon und gilt
    für Panel, Uploads, Entpacken und SFTP gleich.
  - Das Disk-Limit wird beim Schreiben laufend geprüft (Quota-Zähler, jede Minute mit der Messung
    abgeglichen). Zip-Bomben stoppen an den tatsächlich geschriebenen Bytes.
- **Panel als Vermittler:**
  - Listen, Lesen, Schreiben und alle Änderungen laufen über `POST|GET /api/servers/{shortId}/files/{action}`
    im Panel: Same-Origin, Rechte je Aktion, 240 Anfragen pro Minute, Aktivitätsprotokoll.
  - Große Datenmengen gehen am Panel vorbei: Uploads (8-MiB-Teilstücke, fortsetzbar) und Downloads
    (Einmal-Link) laufen mit eigenen JWTs (`purpose` `upload` bzw. `download`, `path`) direkt zum Daemon.
    Tokens eines Zwecks gelten für keinen anderen.
  - Neue Dateien aus dem Editor brauchen `file.create` und dürfen nichts überschreiben, Änderungen
    `file.update`. Hochladen über bestehende Dateien braucht ebenfalls `file.update`.
- **Rechte:** `file.read` (Liste), `file.read-content` (Editor, Download), `file.create` (Ordner, Dateien,
  Uploads, Kopien, URL-Download), `file.update` (Bearbeiten, Umbenennen, Verschieben, chmod),
  `file.delete`, `file.archive` (Packen, Entpacken), `file.sftp` (SFTP-Anmeldung).
- **SFTP:**
  - `golang.org/x/crypto/ssh` und `github.com/pkg/sftp` mit eigenen Handlern auf dem Dateisystem-Paket.
  - Benutzername `<name>.<shortId>`; das Panel prüft Passwort (argon2) oder Schlüssel (SHA256-Fingerabdruck
    und gespeicherter Schlüssel müssen passen), Node, Sperren und `file.sftp`. Antwort sind nur die
    Datei-Rechte.
  - Gesperrt: Shell, `exec`, Weiterleitungen, Symlinks. Drosselung je IP im Daemon, je Benutzername und
    IP im Panel.
  - SSH-Schlüssel verwaltet jeder Nutzer selbst (höchstens 25; Ed25519, ECDSA, RSA ab 2048 Bit).
- **Oberfläche:**
  - Tab „Dateien“ mit Brotkrumen, Mehrfachauswahl, Rechtsklick- und Zeilenmenü, Drag & Drop (auch Ordner),
    Upload-Liste mit Abbruch und Wiederholung, Auftragsliste mit Fortschritt.
  - Editor: CodeMirror 6, Hervorhebung nach Endung (nachgeladen), Strg+S, Warnung bei ungespeicherten
    Änderungen. Binärdateien und Dateien über 5 MiB bieten den Download an.
  - SFTP-Zugangsdaten auf der Dateien-Seite, SSH-Schlüssel unter „Konto → SSH-Schlüssel“.
- **Vertrag:** `packages/shared/src/daemon/files.ts`; Go-Tests schreiben `file-list`, `file-batch`,
  `file-jobs` und `upload-states` nach `daemon/testdata/contract/`.
- **Tests:**
  - Go: Pfade, Sperrliste, Symlink-Ausbruch, Quota, bösartige Archive, Zip-Bomben, SSRF-Sperre,
    Aufträge, API, Uploads und Downloads, SFTP (Anmeldung, Drosselung, Rechte, Quota, Trennen).
  - Vitest: Daemon-Client, SSH-Schlüssel (Fingerabdrücke gegen Go geprüft), Sperrliste in der
    Konfiguration, Pfad-Helfer.
  - Ende-zu-Ende im Browser plus SFTP-Client: Editor, Uploads, Drag & Drop, Downloads, Rechte,
    Archive, URL-Sperre, Sperrliste, SSH-Schlüssel, Sperren des Servers.

## 24. Festlegungen aus Schritt 8 (Aktivitätsprotokoll, Härtung, Deployment)

- **Aktivitätsprotokoll:**
  - Ereignisnamen und Gruppen stehen in `apps/panel/src/lib/activity-events.ts` (auch im Browser nutzbar).
    Die Übersetzung liegt unter `activity.events.<Ereignis>` mit `:` und `.` durch `_` ersetzt;
    `ACTIVITY_PARAMS` legt die Platzhalter fest, ein Vitest prüft beide Sprachen dagegen.
  - Drei Ansichten: Server (Recht `activity.read`, nur `server:*`-Ereignisse; IP-Adressen anderer
    Nutzer sehen nur Admins), Konto (eigene `auth:`- und `account:`-Ereignisse) und Admin (alles,
    Filter nach Gruppe, Nutzer, Server und IP). 50 Einträge pro Seite.
  - Fehlgeschlagene Anmeldungen werden nur für existierende Konten gespeichert, damit das Protokoll
    nicht mit erfundenen Namen gefüllt werden kann.
  - Aufbewahrung über die Einstellung `activityRetentionDays` (Standard 90); der Worker löscht ältere
    Einträge beim Aufräumen alle 15 Minuten.
- **Härtung des Panels:**
  - CSP mit Nonce pro Anfrage (`proxy.ts`, `lib/csp.ts`): `script-src 'self' 'nonce-…' 'strict-dynamic'`,
    `frame-ancestors 'none'`, `form-action 'self' https://discord.com`, bei HTTPS `upgrade-insecure-requests`
    und HSTS. `style-src` erlaubt Inline-Styles (Radix und xterm setzen sie zur Laufzeit).
  - `instrumentation.ts` prüft beim Start die Umgebung; im Produktionsbetrieb beendet sich das Panel bei
    Fehlern, unsichere Werte (HTTP, localhost) erzeugen Warnungen im Log.
  - Das Sprach-Cookie ist bei HTTPS `Secure`. Die Nutzersuche im Admin-Bereich verknüpft Suche und
    Filter jetzt mit UND (vorher überschrieben sie sich).
- **Daemon-Unit:** Capabilities auf `CHOWN`, `DAC_OVERRIDE`, `DAC_READ_SEARCH`, `FOWNER`, `FSETID` und
  `NET_BIND_SERVICE` begrenzt, `ProtectSystem=strict` mit `/var/lib/gsp` beschreibbar, Kernel-, Cgroup-
  und Namespace-Schutz, nur Unix-, IP- und Netlink-Sockets. Abweichend von Abschnitt 13 läuft der
  Daemon als root ohne eigenen Benutzer, weil er Dateien mit der UID der Container anlegen muss; der
  Installer installiert Docker nicht selbst, sondern weist darauf hin.
- **Deployment-Paket:**
  - Ein `Dockerfile` mit den Zielen `panel` (Next.js standalone), `worker` und `migrate`
    (`prisma migrate deploy` und idempotenter Seed). Alle laufen als Nutzer `node`.
  - `deploy/docker-compose.yml`: MariaDB, Redis, `migrate`, Panel (nur `127.0.0.1`), Worker, Caddy im
    Host-Netz und eine tägliche Datenbank-Sicherung. Schreibgeschützte Dateisysteme, keine Capabilities,
    `no-new-privileges`. Pflichtwerte bricht Compose mit Meldung ab.
  - Caddy liest weitere Seiten aus `deploy/caddy/sites/*.caddy`, z. B. den Daemon auf demselben Host.
  - Releases (`v*`-Tags): Daemon-Binaries für amd64 und arm64 mit `SHA256SUMS`, Installer und Unit
    als GitHub-Release; Images unter `ghcr.io/<owner>/gsp-{panel,worker,migrate}`. Ein eingebautes
    `gsp-daemon update` gibt es noch nicht; Updates laufen über das Release und den Installer.
  - Betriebsanleitung: `docs/BETRIEB.md`.
- **Tests:**
  - Playwright-Suite in `e2e/` (Sicherheits-Header und Nonces, blockierte Inline-Handler, Login-Fehlversuche,
    SSH-Schlüssel, 2FA mit Wiederherstellungscode, Rechte von Mitgliedern, Aktivitätsprotokoll). Sie läuft
    in der CI nach dem Build gegen eine frische Datenbank; der Admin meldet sich einmal an.
  - Die CI baut alle Images und prüft die Compose-Datei mit und ohne Pflichtwerte.
  - Vitest: CSP, Startprüfung, Ereignis-Übersetzungen (ICU-Parser für Platzhalter), Seiten-Parameter.

## 25. Festlegungen aus Schritt 9 (Pelican-Import)

Betriebsanleitung: `docs/IMPORT.md`.

- **Auslesen (`packages/shared/src/server/pelican-client.ts`):** Application-API mit Bearer-Schlüssel
  (`papp_…`), nacheinander und seitenweise (100 pro Seite): Nutzer, Nodes, Eggs, Server mit
  `allocations,variables,subusers`. Egg-Exporte (`/eggs/{id}/export?format=json`) nur für benutzte Eggs.
  Weiterleitungen gelten als „kein Pelican“, Antworten sind in Größe und Zeit begrenzt. Der Schlüssel wird
  nicht gespeichert.
- **Vorschau (`packages/shared/src/pelican/plan.ts`):** reine Funktion aus gelesenem Stand, eigener
  Datenbank und Entscheidungen des Admins (Node- und Egg-Zuordnung, Serverauswahl). Fehler blockieren
  einen Server, Hinweise nicht. Sub-User-Rechte übersetzt `permissions.ts`.
- **Passwörter:** Die API liefert keine Hashes. Optional eine eingefügte Liste aus
  `SELECT email, password FROM users`, nur bcrypt; sie liegt bis zum Übernehmen/Verwerfen im `ImportRun`
  und wird dann gelöscht. Umstellung auf argon2id beim ersten Login (vorhandene Logik).
- **Lauf (`ImportRun`):** `PREVIEW` (Stand und Entscheidungen) → `RUNNING` (nach dem Übernehmen,
  `mapping.created` mit den neuen IDs) → `COMPLETED`. Übernehmen läuft in einer Transaktion; der Wechsel
  PREVIEW → RUNNING sperrt den Lauf gegen doppeltes Absenden. Vorhandene Nutzer werden per E-Mail
  zugeordnet, Pelican-Admins werden hier **keine** Admins. 1:1 übernommene Eggs landen in der Kategorie
  „Pelican“ (Namenskonflikt → Nummer, UUID-Konflikt → neue UUID). `externalId` entfällt, wenn sie vergeben
  ist. Variablenwerte werden ohne Regelprüfung übernommen, die Kapazität der Node wird nicht geprüft.
- **Status `importing`:** gesperrt sind Power, Neuinstallation, Sperren, Konsole (Ticket 409 `importing`),
  Datei-API (409 `server_importing`) und SFTP. Der Daemon lehnt Start, Installation und Dateizugriffe
  während des Verschiebens ebenfalls ab (`server_importing`).
- **Dateien (Daemon, `internal/pelican`):** `GET/POST/DELETE /api/servers/{uuid}/import`.
  - Vorbedingungen: Server offline, keine laufenden Dateiaufträge, Pelican-Container (`<uuid>`) nicht
    laufend, Ziel leer.
  - `os.Rename`, bei `EXDEV` Kopie (Rechte, Zeiten, Links) und danach Löschen des Originals; danach
    `chown` auf den Container-Nutzer. Fortschritt in Bytes.
  - Zustand je Server in `<data>/imports/<uuid>.json`; nach einem Neustart wird eine halbe Kopie gelöscht
    bzw. das Löschen des Originals fortgesetzt.
  - Rückweg (`revert`) in umgekehrter Richtung, solange der Eintrag existiert; `DELETE` (Abschluss)
    entfernt ihn.
- **Freigabe:** Die Import-Übersicht fragt die Daemons ab. Meldet einer `imported`, setzt das Panel den
  Status auf frei bzw. `suspended`, wenn der Server in Pelican gesperrt war. Beim Rückweg setzt das Panel
  `importing` erst, nachdem der Daemon den Auftrag angenommen hat.
- **Abweichungen von §15:**
  - Der Daemon stoppt den Pelican-Container nicht selbst; der Admin stoppt den Server in Pelican, der
    Daemon prüft das über Docker.
  - Die API-Adresse hinter einem Proxy ist jetzt `127.0.0.1:8443` (vorher 8080, kollidierte mit Wings).
  - systemd bindet `/var/lib/pelican` und `/var/lib/gsp` getrennt ein, daher wird standardmäßig kopiert;
    ein Drop-in mit `ReadWritePaths=/var/lib` erlaubt sofortiges Verschieben (`docs/IMPORT.md`).
- **Tests:** Go-Tests für Umzug, Rückweg, Kopie über Dateisystemgrenzen, Vorbedingungen und Wiederaufnahme
  nach Abbruch; Vertragstests für den Status; Vitest für Schemas, Zuordnung und Client
  (`pelican/fixture.ts` simuliert die API); Playwright-Test mit simuliertem Pelican (`e2e/tests/import.spec.ts`).

## 26. Nachträge zu Phase 1 (Sub-User, API-Keys, Apache)

- **Sub-User** (Tab „Nutzer“ am Server, `server/services/subusers.ts`):
  - Hinzufügen per E-Mail eines vorhandenen Kontos, höchstens 50 pro Server. Der Besitzer und man selbst
    lassen sich nicht hinzufügen.
  - `mergeSubuserPermissions`: Wer ändert, vergibt und entzieht nur Rechte, die er selbst hat; alle anderen
    bleiben. Implizite Leserechte werden ergänzt (auch in der Oberfläche beim Anhaken).
  - Wird etwas entzogen oder der Sub-User entfernt, sperrt das Panel seine Tokens auf der Node
    (`/ws/revoke`); der Daemon trennt Konsole und SFTP. Ist die Node nicht erreichbar, laufen Tokens
    nach höchstens 10 Minuten ab, SFTP prüft beim nächsten Login neu.
  - Sub-User ohne `user.read` sehen im Tab nur sich selbst und können den Server verlassen.
  - Aktivitäten `server:subuser.created|updated|deleted` (Filter „Nutzer“).
- **API-Keys** (Konto → API-Schlüssel, `server/services/api-keys.ts`, Doku: [`docs/API.md`](API.md)):
  - Format `gsp_<8>.<43>`, gespeichert: Präfix (eindeutig) und SHA-256 des geheimen Teils; Vergleich in
    konstanter Zeit. Ablauf optional, IP-Liste (CIDR) optional, höchstens 25 pro Konto.
  - Wirksame Rechte = Scopes ∩ aktuelle Rechte. Server-Zugriff über `apiServerAccess` (Rechte des Nutzers,
    gefiltert nach Scopes); Admin-Scopes nur mit Admin-Recht und, falls Pflicht, eingerichteter 2FA.
  - `/api/v1/*` über `apiHandler`: Bearer-Auth (keine Cookies, kein CSRF), 240 Anfragen pro Key und Minute,
    30 Fehlversuche pro IP und Minute. Die Anfrage läuft in einem `AsyncLocalStorage`-Kontext, damit
    `logActivity` den Key in `ActivityLog.apiKeyId` einträgt; die Oberfläche zeigt „API“.
  - Konsolenbefehle über die API gehen per `POST /commands` an den Daemon (eine Zeile, höchstens 4000
    Zeichen) und werden als `server:console.command` protokolliert.
- **Apache statt Caddy:** Wer auf dem Host schon Apache (oder einen anderen Webserver auf 80/443) betreibt,
  startet den Compose-Stack mit `--scale caddy=0` und nutzt die Beispiele in `deploy/apache/`
  (Anleitung in [`docs/BETRIEB.md`](BETRIEB.md)).

## 27. Backups (Phase 2, Schritt 10)

Anleitung für Admins: [`docs/BACKUPS.md`](BACKUPS.md). Umsetzung:

- **Daemon** (`daemon/internal/backup`):
  - `files.WriteBackup` packt das ganze Volume als tar.gz; Symlinks bleiben Links, Dateien, die während
    des Packens schrumpfen, werden aufgefüllt. Die Egg-Denylist gilt nicht, die Ausnahmen des Backups schon.
  - `Store` mit `localStore` (`<data>/backups/<uuid>.tar.gz`, über `.part` und Umbenennen) und `rcloneStore`
    (`operations.Rcat`, Backends s3, sftp, onedrive, drive, dropbox; `local` nur zum Zwischenspeichern in
    `<data>/tmp`, das beim Start geleert wird).
  - Optionen, die rclone Befehle ausführen oder lokale Dateien lesen ließen, sind verboten; Namen nur
    `[a-z][a-z0-9_]*`.
  - Höchstens ein Auftrag pro Server. Beim Zurückspielen setzt der Server `restoring`: Start, Installation,
    Import, Löschen, Datei-API und SFTP lehnen mit `server_restoring` ab. Prüfsumme (SHA-256) wird vor dem
    Entpacken geprüft; `truncate` leert das Volume vorher.
  - Download per Einmal-JWT mit `purpose: "backup"`, `path` = Backup-UUID und Recht `backup.download`;
    der Daemon meldet `server:backup.download` über `/api/remote/activity`.
- **Panel:**
  - `BackupTarget.config`: JSON nach `backupTargetConfigSchema` (packages/shared/src/backups), mit `APP_KEY`
    verschlüsselt; das lokale Ziel (aus der Migration, `id = "local"`) hat eine leere Konfiguration.
    `toDaemonBackupTarget` übersetzt in rclone-Optionen. Geheimnisse gehen nie in die Oberfläche zurück;
    leere Felder behalten den alten Wert.
  - OAuth (OneDrive, Google Drive, Dropbox): Authorization Code mit PKCE, state und Verifier in einem
    verschlüsselten Cookie (10 Minuten, nur für den Callback-Pfad, an den Admin gebunden). Rücksprung:
    `/api/backup-targets/oauth/callback`. Erneuerte Tokens meldet der Daemon; übernommen wird nur ein
    gültiges Token, keine anderen Optionen.
  - `Backup`: `completedAt = null` heißt „läuft“, `isSuccessful`/`error` das Ergebnis, `restoringAt` eine
    laufende Wiederherstellung (dazu `Server.status = restoring`).
  - Abgleich beim Anzeigen und vor neuen Aufträgen: Offene Aufträge, die der Daemon nach 2 Minuten nicht
    mehr kennt, gelten als abgebrochen; eine hängende Wiederherstellung gibt den Server wieder frei.
  - Limit `Server.backupLimit` (0 = keine Backups); fehlgeschlagene zählen nicht. Im Panel lehnt ein neues
    Backup am Limit ab; Zeitpläne (Abschnitt 28) löschen stattdessen das älteste freie Backup.
  - Aufbewahrung pro Ziel und Server (`backupsToPrune`): nach jedem erfolgreichen Backup per `after()`;
    gesperrte bleiben, das neueste erfolgreiche immer.
  - Beim Löschen eines Servers werden seine Backups bei den Zielen mitgelöscht (Fehler nur protokolliert).
  - Aktivitäten `server:backup.*` (Filter „Backups“) und `admin:backup-target.*`; API v1 unter
    `/api/v1/servers/{id}/backups` (siehe `docs/API.md`).

## 28. Zeitpläne und Tasks (Phase 2, Schritt 11)

- **Cron** (`packages/shared/src/schedules.ts`): fünf Felder, ausgewertet mit `cron-parser` in der Zeitzone
  `Europe/Berlin` (wie die Anzeige im Panel; Sommerzeit inklusive). Erlaubt sind Zahlen, `*`, Listen,
  Bereiche, Schritte, Monats- und Tagesnamen, `L` und `#`; `H` (Zufall) nicht. Ein Ausdruck ohne künftigen
  Termin (31. Februar) wird abgelehnt. Panel und Worker berechnen `nextRunAt` mit derselben Funktion.
- **Aufgaben:** `COMMAND` (eine Zeile, höchstens 4000 Zeichen), `POWER` (start/stop/restart/kill) und
  `BACKUP` (`payload` = JSON `{ignore, targetId}`, `targetId = null` heißt Standardziel). Höchstens 25
  Zeitpläne pro Server und 10 Aufgaben pro Zeitplan; vor jeder Aufgabe bis zu 900 s Wartezeit.
  `continueOnFailure` lässt den Lauf nach einem Fehler weiterlaufen, sonst endet er.
- **Rechte:** Lesen, Anlegen, Ändern, Löschen über `schedule.*`; Aufgaben und „Jetzt ausführen“ brauchen
  `schedule.update`. Eine Aufgabe anlegen, ändern oder auslösen darf nur, wer ihre Aktion auch selbst
  ausführen darf (`control.console.write`, das passende `control.*`-Recht, `backup.create`). So kann ein
  Sub-User über Zeitpläne nicht mehr tun als direkt.
- **Worker** (`apps/worker/src/jobs/schedules.ts`):
  - Queue `schedule-tick` alle 15 s: gibt hängende Läufe frei, ergänzt fehlende Termine und beansprucht
    fällige Zeitpläne (`enabled` und `nextRunAt <= jetzt`, oder `runRequestedAt` gesetzt) per bedingtem
    Update auf `isProcessing`. Damit läuft ein Zeitplan auch mit mehreren Workern nie doppelt.
  - Queue `schedule-runs` (Parallelität `WORKER_CONCURRENCY × 4`, Läufe warten meist): arbeitet die
    Aufgaben der Reihe nach ab und setzt vor jeder `processingAt`. Bleibt das länger als 25 Minuten aus,
    gilt der Lauf als hängend. Abgebrochene Jobs werden nicht wiederholt (`maxStalledCount: 0`), damit
    kein Befehl doppelt ankommt. Beim Beenden brechen Wartezeiten ab und der Zeitplan wird freigegeben.
  - Ergebnis in `lastRunAt`, `lastRunStatus` (`ok`, `failed`, `skipped`) und `lastRunError`; danach der
    nächste Termin ab Ende des Laufs. Übersprungen wird, wenn der Server gesperrt, in Installation,
    Import, Transfer oder Wiederherstellung ist, oder bei „nur wenn online“ nicht läuft.
  - Backups wie im Panel, aber am Limit wird das älteste nicht gesperrte, erfolgreiche Backup gelöscht
    (`server:backup.deleted` mit `rotated: true`). Name: Zeitplan und Uhrzeit. Die Konfiguration der Ziele
    liest der Worker mit `decodeBackupTargetConfig` aus `packages/shared/src/server`.
- **Panel:** Tab „Zeitpläne“ mit Liste, Formular (Vorlagen, Vorschau der nächsten fünf Termine) und
  Aufgaben (Dialog, Reihenfolge per Pfeil). „Jetzt ausführen“ setzt `runRequestedAt`; der Worker startet
  innerhalb weniger Sekunden, auch bei inaktiven Zeitplänen.
- Aktivitäten `server:schedule.*` (Filter „Zeitpläne“); Fehlschläge meldet der Worker ohne Akteur.
  API v1 unter `/api/v1/servers/{id}/schedules` (siehe `docs/API.md`).

## 29. Datenbank-Hosts und Datenbanken (Phase 2, Schritt 12)

Anleitung für Admins: [`docs/DATABASES.md`](DATABASES.md). Umsetzung:

- **Hosts** (`DatabaseHost`, Admin-Recht `database-hosts.manage`): Adresse, Port, Benutzer, Passwort
  (mit `APP_KEY` verschlüsselt), optionale Höchstzahl und Node. Gespeichert wird nur nach erfolgreichem
  Verbindungstest; dabei prüft `SHOW GRANTS`, dass der Zugang globale Rechte mit `GRANT OPTION` und
  `CREATE USER` hat. Löschen nur ohne Datenbanken (`ServerDatabase.host` ist `onDelete: Restrict`).
- **Verbindung** (`apps/panel/src/server/database-host-client.ts`): `mariadb`-Treiber, eine Verbindung pro
  Aktion, 5 s Verbindungs- und 15 s Abfrage-Timeout, keine Mehrfachbefehle. Werte (Benutzer, Host-Teil,
  Passwort) gehen als Platzhalter in die Befehle; Datenbanknamen nur über `quoteIdentifier`
  (`[A-Za-z0-9_]{1,64}`). Funktioniert mit MariaDB und MySQL 8.
- **Namen:** Datenbank `s<kurz-id>_<name>` (Name: `[A-Za-z0-9_]`, bis 48 Zeichen), Benutzer
  `u<kurz-id>_<12 Hex-Zeichen>`; beide pro Host eindeutig (Unique-Index). Passwort: 32 Zeichen aus
  Buchstaben und Ziffern ohne verwechselbare Zeichen, per Ablehnungsverfahren gleichverteilt.
- **Rechte des Benutzers:** nur auf seiner Datenbank (`DATABASE_GRANTS`: Daten, Schema, Views,
  Routinen, Events, Trigger), ohne `GRANT OPTION`. Zeichensatz `utf8mb4_unicode_ci`.
- **Anlegen:** Host-Wahl wie in der Anleitung; erst der Eintrag im Panel (die Unique-Indizes verhindern
  doppelte Namen bei gleichzeitigen Anfragen), dann Datenbank, Benutzer und Rechte auf dem Host. Scheitert
  ein Schritt, wird auf dem Host Angelegtes entfernt und der Eintrag gelöscht.
- **Löschen** auf dem Host zuerst; ist er nicht erreichbar, bleibt der Eintrag. Beim Löschen eines Servers
  versucht das Panel alle seine Datenbanken zu entfernen, Fehler werden nur protokolliert.
- Server-Rechte `database.*`; das Passwort gibt es nur mit `database.view-password` (Dialog im Panel,
  `?include=password` in der API). Aktivitäten `server:database.*` (Filter „Datenbanken“) und
  `admin:database-host.*`; API v1 unter `/api/v1/servers/{id}/databases` (siehe `docs/API.md`).
- Tests gegen einen echten Host: `TEST_DATABASE_HOST_URL` (Vitest, `database-host-client.test.ts`) und
  `E2E_DATABASE_HOST_URL` (Playwright), in der CI der Root-Zugang des MariaDB-Dienstes.

## 30. Server-Transfer (Phase 2, Schritt 13)

Anleitung für Admins: [`docs/TRANSFERS.md`](TRANSFERS.md). Umsetzung:

- **Datenmodell:** `ServerTransfer` mit alter und neuer Node, alten und neuen Allocations, `backupIds`
  (lokale Backups, die mitziehen), `suspended` (Sperre vor dem Transfer), `actorId`, Status
  `PENDING → RUNNING → SUCCESS | FAILED`, `error` und `cleanedAt` (beide Nodes aufgeräumt). Während des
  Transfers hat der Server den Status `transferring`; die neuen Allocations sind schon für ihn reserviert
  (`serverId` gesetzt), die Daemon-Konfiguration enthält aber nur die Allocations der aktuellen Node.
- **Start** (`startTransfer` in `apps/panel/src/server/services/transfers.ts`): Statuswechsel per
  bedingtem Update (nur aus `null`/`suspended`, sonst `busy`), Kapazitätsprüfung, kein laufendes Backup.
  Dann `POST /api/transfers` an die Ziel-Node (Node-Token, vollständige Server-Konfiguration): Der Daemon
  legt den Server leer und gesperrt an und merkt sich den Zustand in `<data>/transfers/<uuid>.json`. Ein
  liegengebliebener Ziel-Server aus einem früheren Versuch wird einmal gelöscht und erneut angelegt.
  Danach signiert das Panel ein Ed25519-JWT (Zweck `transfer`, Zielgruppe die UUID der Ziel-Node,
  15 Minuten) und schickt `POST /api/servers/{uuid}/transfer {url, token, backups}` an die Quelle.
  Scheitert ein Schritt, wird alles zurückgenommen.
- **Daten** (Daemon, `internal/transfer`): Die Quelle stoppt den Server (`StopForTransfer`) und streamt
  per `multipart/form-data` an `POST /api/transfers/{uuid}/archive` der Ziel-Node: `archive` (`tar.gz`
  wie bei Backups), `archive-checksum`, je lokalem Backup `backup:<uuid>` und `backup-checksum:<uuid>`.
  `X-Transfer-Total` trägt die erwartete Größe für den Fortschritt. Das Ziel entpackt beim Lesen,
  prüft SHA-256 und meldet `POST {panel_url}/api/remote/servers/{uuid}/transfer {successful, error}`
  (bis zu 8 Versuche). Die Quelle meldet nur Fehler; nach Erfolg bleibt der Server dort im Zustand
  `sent` gesperrt, auch über einen Neustart hinweg.
- **Abschluss:** Erfolg setzt in einer Transaktion Node und primäre Allocation um, gibt die alten
  Allocations frei und stellt den Status wieder her (`suspended` oder `null`); danach
  `DELETE /api/servers/{uuid}` auf der Quelle (entfernt auch die übertragenen Backups und den
  Transfer-Zustand). Fehler oder Abbruch geben die neuen Allocations frei, löschen den Server auf dem Ziel
  und rufen `DELETE /api/servers/{uuid}/transfer` auf der Quelle (gibt den Server frei). Was nicht
  aufgeräumt werden konnte, holt das Panel beim nächsten Aufruf der Transfer-Seite nach (`cleanedAt`).
- **Abgleich:** Bleibt ein Transfer länger als zwei Minuten ohne Meldung, fragt das Panel beim Aufruf
  `GET /api/servers/{uuid}/transfer` auf Ziel und Quelle ab und schließt passend ab (Ziel `failed` oder
  ohne Server → Fehler; Quelle ohne laufenden Transfer → Fehler). Der Fortschritt kommt von der Quelle.
- **Sperre im Daemon:** `server.transferring` blockiert Start, Installation, Import, Wiederherstellung,
  Löschen, Datei-API, SFTP und Backups mit `server_transferring` (409); der Zustand steht im Snapshot.
  Das Panel lehnt Bearbeiten, Startparameter, Neuinstallation, Sperren, Löschen und Power ab.
- **Nodes:** Eine Node mit aktivem Transfer lässt sich nicht löschen; abgeschlossene Transfers werden mit
  ihr entfernt.
- Aktivitäten `admin:server.transfer.started|cancelled` und `server:transfer.completed|failed` (Filter
  „Verwaltung“). Tests: `daemon/internal/api/transfers_test.go` (zwei echte Daemons über HTTP,
  Fehlerfall, Wiederaufnahme nach Neustart, Vertragsdateien) und `TestTransferStopsAndBlocksServer`.

## 31. Benachrichtigungen (Phase 2, Schritt 14)

Anleitung: [`docs/NOTIFICATIONS.md`](NOTIFICATIONS.md). Umsetzung:

- **Ereignisse und Texte** (`packages/shared/src/notifications.ts`): `server.crashed`,
  `server.install_failed`, `backup.completed|failed|restore_failed`, `transfer.completed|failed` sowie
  `node.offline|online` (nur globale Ziele). `buildDiscordMessage` baut das Embed auf Deutsch oder Englisch
  mit `allowed_mentions: { parse: [] }`; Namen und Fehlertexte werden für Markdown und `@` maskiert und
  gekürzt. Webhook-Adressen prüft `parseDiscordWebhookUrl` (nur Discord-Hosts, optional `thread_id`);
  gesendet wird immer an die kanonische Adresse `https://discord.com/api/webhooks/{id}/{token}?wait=true`
  ohne Weiterleitungen (`sendDiscordWebhook` in `@gsp/shared/server`, 10 s Zeitlimit).
- **Datenmodell:** `NotificationTarget` (`serverId` null = global, `webhookUrl` mit `APP_KEY`
  verschlüsselt, `events` als JSON, `locale`, `enabled`, `lastError`, `lastSentAt`) und
  `NotificationDelivery` (Status `PENDING → SENT | FAILED`, `attempts`, `nextAttemptAt`, `lockedUntil`).
  `Node.offlineSince` merkt sich einen Ausfall.
- **Ausgang:** `queueNotification` (`@gsp/db`) legt pro abonnierendem Ziel eine Zustellung an, höchstens
  50 offene pro Ziel. Das Panel ruft es über `notify()` auf (Fehler werden nur geloggt, die auslösende
  Aktion scheitert nie daran), der Worker für Node-Ereignisse.
- **Zustellung** (Worker, Queue `notifications`, alle 5 s): Zustellungen werden per bedingtem Update auf
  `lockedUntil` beansprucht (mehrere Worker stören sich nicht), pro Ziel nacheinander, verschiedene Ziele
  parallel. Rate-Limit und vorübergehende Fehler verschieben den Rest des Ziels (`Retry-After` von Discord
  oder 30 s, 2 min, 10 min, 30 min, 60 min; höchstens 6 Versuche). 401/403/404 schaltet das Ziel ab und
  verwirft seine offenen Zustellungen. Die Bereinigung löscht erledigte Einträge nach 14 Tagen.
- **Abstürze:** Der Daemon meldet jeden Absturz an `POST /api/remote/servers/{uuid}/crash`
  (`{exitCode, oomKilled, crashes, restartIn, at}`, bis zu 5 Versuche im Hintergrund); das Panel schreibt
  `server:crashed` ins Aktivitätsprotokoll und benachrichtigt. Vertrag:
  `daemon/testdata/contract/server-crash.json`.
- **Node-Ausfall:** Nach jeder Telemetrie-Runde setzt der Worker `offlineSince` für Nodes, die seit drei
  Minuten nicht erreichbar sind (nur wenn sie sich schon einmal gemeldet haben), und löscht es wieder,
  sobald sie antworten. Beide Übergänge per bedingtem Update, damit jede Meldung genau einmal kommt; Nodes
  im Wartungsmodus lösen keine Nachricht aus.
- **Rechte:** `notifications.manage` (Admin) für globale Ziele; pro Server `notification.read|create|
update|delete` (Ändern, Anlegen und Löschen schließen Lesen ein). Höchstens 25 globale Ziele und 5 pro
  Server. Testnachrichten gehen direkt am Ausgang vorbei raus und zeigen die Antwort von Discord sofort.
- Aktivitäten `admin:notification.*` und `server:notification.created|updated|deleted|tested`. Tests:
  `packages/shared/src/notifications.test.ts`, `discord-webhook.test.ts`,
  `apps/worker/src/jobs/notifications.test.ts` (echte Datenbank: Wiederholung, Abschalten, Node-Ausfall),
  `TestCrashRestartsWithLimit`, `TestCrashContract` und die E2E-Tests in `e2e/tests/notifications.spec.ts`.

**Nachtrag: Versionsprüfung Panel ⇄ Daemon.** `DAEMON_API_VERSION` (shared) und `APIVersion` (Daemon)
stehen auf 3 (seit dem GitHub-Abgleich, §32) und steigen mit jeder Vertragsänderung, die die Gegenseite nicht versteht. Der Daemon sendet
sie in jeder Antwort als `X-GSP-API-Version` und in `GET /api/system`; der Worker speichert sie in
`Node.daemonApiVersion`. Passt eine Antwort nicht zum Schema oder ist ein Endpunkt unbekannt, meldet der
Daemon-Client bei abweichender Version `daemon_outdated` bzw. `panel_outdated` statt `invalid_response`.
Die Admin-Oberfläche zeigt abweichende Nodes mit „Daemon veraltet“. Builds ohne Git-Informationen melden
die Version `dev`.

## 32. GitHub-Repositories pro Server

- **Modell:** `ServerGitRepo` (Repository `owner/name`, Branch/Tag oder leer = Standard-Branch, Zielordner
  relativ zum Server-Verzeichnis, Token mit `APP_KEY` verschlüsselt, Schalter „Spiegeln“, zuletzt gemeldeter
  Commit, Zeitpunkt und Fehler). Höchstens 10 pro Server (`GIT_REPOS_MAX`, `MaxGitRepos` im Daemon).
- **Konfiguration:** Das Panel schickt die Repositories (Token entschlüsselt) als `git` in der
  Server-Konfiguration; das Feld fehlt, wenn keine verbunden sind, damit ältere Daemons die Konfiguration
  weiter annehmen. Ändern, Anlegen und Löschen schicken die Konfiguration sofort an die Node.
- **Abgleich (Daemon, `internal/gitsync`):** nur beim Start bzw. Neustart, nach der Vorbereitung des
  Volumes und vor dem Image-Pull. Der aktuelle Commit kommt aus `info/refs` (Smart-HTTP, ohne `git` auf der
  Node), Reihenfolge Branch → Tag; das Archiv aus `api.github.com/repos/{repo}/tarball/{sha}` (höchstens
  2 GiB gepackt, Entpacken über `os.Root` mit Denylist, Quota und ohne Symlinks). Heruntergeladen wird nur,
  wenn sich der Commit gegenüber `<data>/git/<uuid>.json` geändert hat oder der Ordner fehlt. „Spiegeln“
  entfernt danach alles im Ordner, was nicht im Archiv war (gesperrte Pfade bleiben). Mit `source`
  („Ordner im Repository“, API-Version 5) werden nur Einträge unter diesem Ordner entpackt und das Präfix
  abgeschnitten; fehlt der Ordner im Archiv, bleibt das Ziel unverändert und der Abgleich meldet einen
  Fehler. Das Panel schickt `source` nur, wenn es gesetzt ist, und lehnt es bei Daemons < 5 ab
  (`DisallowUnknownFields`). Fehler halten den
  Start nicht auf: Der Server startet mit dem bisherigen Stand, Konsole und Panel bekommen die Ursache.
  Zwischenstand alle 2 s in der Konsole; Anteil aus Content-Length, sonst aus `git/trees/{sha}?recursive=1`
  (Dateien und ungepackte Bytes im übernommenen Teil, gezählt beim Entpacken), sonst geschätzt aus der in
  `<data>/git/<uuid>.json` gemerkten Archivgröße (`{"<id>":{"commit":…,"archiveBytes":…}}`; das ältere
  Format `{"<id>":"<sha>"}` wird weiter gelesen).
- **Meldung:** `POST /api/remote/servers/{uuid}/git` mit `{results: [{id, commit, changed, error, at}]}`
  (Vertrag `daemon/testdata/contract/server-git.json`, bis zu 5 Versuche im Hintergrund). Das Panel
  speichert Stand und Fehler und protokolliert `server:github.synced` bzw. `server:github.failed` (nur beim
  ersten Fehlschlag in Folge).
- **Rechte:** `github.read|create|update|delete` (Sub-User); Aktivitäten `server:github.created|updated|
deleted`. Neue Repositories werden abgelehnt, wenn die Node einen Daemon mit API-Version < 3 meldet.
- Tests: `packages/shared/src/github.test.ts`, `daemon/internal/gitsync/gitsync_test.go` (Fake-GitHub),
  `daemon/internal/files/tree_test.go`, `daemon/internal/server/git_test.go`, Vertragstests und der
  E2E-Test „GitHub“ in `e2e/tests/import.spec.ts`.

## 33. Updates von Panel und Daemons

- **Host-Skript `deploy/update.sh`:** Es läuft als root auf dem Panel-Host, ein flock verhindert parallele
  Läufe. Den Austausch mit Panel und Worker übernimmt der Ordner `deploy/update` (im Container `/update`):
  - `updater.json`, `state.json`, `status.json`, `update.log`, `deployed`
  - `inbox/*.json`: Aufträge `check` und `update`
  - `daemon/`: Binaries und `manifest.json`

  Schemas: `packages/shared/src/updates.ts`. Das Panel mountet den Ordner nur lesend, `inbox/` beschreibbar.
  `gsp-update.path` (PathExistsGlob auf die Inbox) startet `update.sh handle-request`, ein Timer startet
  täglich `check`.

- **Betriebsarten:**
  - Git: fetch, `@{u}`, Fast-Forward, `compose up --build`.
  - Release: `GSP_REGISTRY` gesetzt, neuestes GitHub-Release als `GSP_TAG`, `compose pull`.

  Vor jedem Update läuft ein DB-Backup. Neue Daemon-Binaries entstehen in `.daemon-next` und werden erst
  nach erfolgreichem `/api/health` nach `daemon/` verschoben. Die Datei `deployed` hält fest, welche
  Version tatsächlich läuft: Ein abgebrochenes Update gilt weiter als „Update verfügbar“.

- **Daemon (API-Version 4, `internal/selfupdate`):** `POST /api/update` nimmt ein Manifest entgegen
  (Version, Binaries pro `linux-amd64|arm64` mit SHA-256 und Größe, optional die Unit).
  1. Der Daemon lädt die Dateien über `GET /api/remote/daemon/files/{name}` (Node-Token, nur Namen aus dem
     Manifest).
  2. Er prüft Hash, Größe und die Ausgabe von `<new> version`.
  3. Er legt alles in `<data>/update/` ab und schreibt `ready`.
  4. `gsp-daemon-update.path` startet `gsp-daemon apply-update` als root: `check-config`, Binary bzw. Unit
     tauschen, Neustart, nach 5 Sekunden `is-active`, sonst Rollback.

  `GET /api/update` liefert den Zustand (`idle|downloading|staged|applying|succeeded|failed`). Fehler:
  `update_running`, `update_unavailable`, `update_no_binary`, `update_same_version`.

- **Panel/Worker:**
  - Node-Felder `daemonUpdateVersion`, `daemonUpdateRequestedAt` und `daemonUpdateError`.
    `nodeDaemonUpdateState` (`packages/shared/src/server/daemon-updates.ts`) unterscheidet `unknown`,
    `current`, `unsupported` (API < 4), `updating`, `failed` und `outdated`.
  - Der Worker (`jobs/daemon-updates.ts`) prüft jede Minute laufende Updates. Ist die Einstellung
    `updates.autoUpdateDaemons` an (Standard), stößt er veraltete, erreichbare Nodes ohne Wartungsmodus an.
    Nach einem Fehlschlag fragt er erst nach 30 Minuten erneut.
  - Seite `/admin/updates` mit dem Recht `system.update`. Aktivitäten: `admin:update.panel`,
    `admin:update.node` und `admin:update.auto`.
- **Tests:**
  - `daemon/internal/selfupdate/selfupdate_test.go` (Stage, Apply, Rollback)
  - `daemon/internal/api/updates_test.go` und der Vertrag `update-info.json`
  - `packages/shared/src/server/daemon-updates.test.ts`
  - `apps/worker/src/jobs/daemon-updates.test.ts`
  - der E2E-Test `e2e/tests/updates.spec.ts`

## 34. Node-Einrichtung per Befehl

- **Einmal-Token:** `Node.installTokenHash` (SHA-256) und `installTokenExpiresAt` (1 Stunde). Erzeugt unter
  Nodes → Node → Konfiguration (`createNodeInstallCommand`, Aktivität `admin:node.install-command`); ein neuer
  Befehl ersetzt den alten. Das Token (`gspi_` + 32 Zeichen) steht nur im angezeigten Befehl.
- **`GET /api/install/node`:** Bash-Skript ohne Geheimnisse (`server/install/node-script.ts`), Panel-Adresse
  aus `APP_URL`. Alles läuft in `main`, das erst nach dem vollständigen Lesen startet (`curl | bash`). Die
  Units des Selbstupdates sind eingebettet (`daemon-units.ts`, ein Test vergleicht sie mit `deploy/daemon`).
- **`GET /api/install/node/config`:** liefert `config.yml` gegen `Authorization: Bearer gspi_…` und verbraucht
  das Token atomar (Aktivität `admin:node.installed`); Fehlversuche 20 je IP und 15 Minuten. Binary und
  `gsp-daemon.service` lädt das Skript danach mit dem Node-Token über `/api/remote/daemon/files/{name}` (§33),
  also aus `deploy/update/daemon`. Ohne Manifest zeigt die Seite einen Hinweis statt des Befehls.
- Tests: `server/install/*.test.ts` (Syntax mit `bash -n`, Zitieren), E2E „Node per Installationsbefehl
  einrichten“ in `e2e/tests/updates.spec.ts`.

## 35. Installer und Einrichtung im Browser

- **`deploy/install.sh`:** läuft per `curl … | sudo bash` (klont nach `/opt/gsp`) oder aus einem Checkout.
  Fragt Domain, E-Mail und eine optionale Node-Domain auf demselben Host (oder `--domain`, `--email`,
  `--node-domain`, `--yes`), installiert fehlende Pakete und Docker, legt `deploy/.env` mit neuen Schlüsseln an
  (nur beim ersten Lauf), bei Node-Domain `deploy/caddy/sites/node.caddy`, startet Compose, wartet auf
  `/api/health` und ruft `deploy/update.sh install` (Update-Dienst, Daemon-Binaries für §34). Zum Schluss
  stehen `https://<Domain>/setup` und der Einrichtungscode im Terminal.
- **`SETUP_TOKEN`:** Solange es keinen Root-Admin gibt, leiten `/login` und `/register` nach `/setup`; das
  erste Konto entsteht dort nur mit diesem Code (`setupCodeValid`, Vergleich ohne Groß/Klein). Ohne Wert gilt
  wie bisher: Wer zuerst kommt, wird Root-Admin.
- **`/setup`** (Schritt 1, öffentlich): Code, Panel-Name, Konto → `registerWithPassword` + `general.panelName`.
  **`/setup/node`** (Root-Admins): legt bei Bedarf den Standort `main` und die Node an; „Auf diesem Server“
  heißt HTTPS über Port 443 hinter Caddy (`behindProxy`), sonst 8443. Vorbelegt mit `SETUP_NODE_FQDN`.
  Danach geht es auf der Konfigurationsseite mit dem Installationsbefehl weiter. Hat ein Root-Admin noch
  keine Node, verweist die Serverliste auf `/setup/node`.

## 36. Import aus Pterodactyl, PufferPanel und per SFTP

- **Pterodactyl** nutzt denselben Import wie Pelican (§25). `fetchPelicanSnapshot` erkennt das Panel:
  `GET /api/application/eggs` gibt es nur bei Pelican; antwortet dort 404 und `/api/application/nests` mit 200,
  ist es Pterodactyl. Dann kommen die Eggs aus `/nests/{id}/eggs?include=variables`, und
  `pterodactylEggExport` baut daraus eine PTDL_v2-Datei; leere Felder werden über `config.extends` bzw.
  `script.extends` vom Eltern-Egg aufgefüllt (Kreise enden nach 10 Schritten). `ImportRun.source` ist
  `pelican` oder `pterodactyl`; Vorschau, Übersicht und die Kategorie übernommener Eggs nennen das Panel.
  Der Daemon sucht die Dateien eines Servers erst unter `import.pelican_volumes`, dann unter
  `import.pterodactyl_volumes` und merkt sich den Ordner (`sourceDir`) für das Zurückgeben.
- **SFTP-Import** (API-Version 6) ist ein Dateiauftrag (`kind: "sftp"`) wie Packen oder Download: Das Panel
  reicht Host, Port, Benutzer, Passwort bzw. Schlüssel, Ordner und optional den Host-Fingerabdruck an
  `POST /api/servers/{uuid}/files/sftp-import`, ohne etwas zu speichern. Der Daemon prüft die Zieladresse
  nach der Namensauflösung wie bei Downloads (private Netze nur mit `allowPrivate`, das das Panel nur für
  Admins mit `servers.manage` setzt), listet den entfernten Ordner, prüft den Speicherplatz und kopiert
  Datei für Datei über `writeAtomic` (Denylist, Quota, Besitzer). Symlinks und Sonderdateien werden
  übersprungen. Abbrechen schließt die SSH-Verbindung.
- **PufferPanel** hat Vorlagen statt Eggs; eine automatische Übersetzung wäre unzuverlässig. Der Weg ist
  deshalb: Server hier anlegen, dann SFTP-Import mit der Vorlage „PufferPanel“ (Port 5657, Benutzer
  `E-Mail#Server-ID`). Die Vorlage „Wings“ (Port 2022, `Benutzer.Server-ID`) holt Dateien aus Pterodactyl
  oder Pelican auf einem anderen Rechner, ohne den Daemon dort zu installieren.
