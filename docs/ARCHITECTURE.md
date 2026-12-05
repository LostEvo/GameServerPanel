# GameServerPanel – Architektur (Entwurf zur Freigabe)

Stand: 2026-12-05 · Status: **Entwurf**, noch kein Code

Dieses Dokument hält alle Entscheidungen aus der Fragerunde fest. Nach deiner Freigabe ist es die
verbindliche Grundlage für den Aufbau.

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

| Baustein | Technik | Aufgabe |
|---|---|---|
| `apps/panel` | Next.js 15 (App Router), TypeScript, Tailwind, shadcn/ui (Radix), Prisma, Auth.js v5 | Oberfläche, Rechte, Datenhaltung, öffentliche REST-API, Remote-API für Nodes |
| `apps/worker` | Node.js/TypeScript, BullMQ | Telemetrie-Historie, Zeitpläne, Mails, Discord-Webhooks, Log- und Metrik-Aufräumen |
| `daemon/` | Go 1.24, Docker SDK, `gorilla/websocket`, `pkg/sftp` | Container-Lifecycle, Ressourcenlimits, Konsole, Dateien, SFTP, Backups, Konsolen-Logs |
| Datenbank | MariaDB 11 | Gesamter Zustand des Panels |
| Redis | Redis 7 | Queues, Rate-Limits, Pub/Sub, kurzlebige Caches |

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
daemon/             Go-Modul (cmd/daemon, internal/{api,docker,server,files,sftp,backup,logs,metrics,config})
deploy/             docker-compose.yml, Caddyfile, install-daemon.sh, systemd-Unit
docs/               Architektur, API, Betrieb
```

Trennung von Logik und UI: Seiten und Komponenten rufen nur Funktionen aus `src/server/services`
auf. Jede Service-Funktion prüft Rechte selbst und validiert Eingaben mit Zod; Server Actions und
REST-Routen sind nur dünne Hüllen darum.

## 3. Design-System

Übernommen aus `Gmod-Gamemode/WebPanelV2` (`DESIGN.md`, `globals.css`, `tailwind.config.ts`), die
selbst dem DRM-Panel folgen. **Einzige Änderung: Indigo wird zu dunklem Lila.**

| Token | Wert | Verwendung |
|---|---|---|
| `bg` | `#0c0d10` | Seite |
| `panel` | `#14161b` | Karten |
| `sunken` | `#101216` | Eingabefelder, Konsole |
| `overlay` | `#1a1d23` | Menüs, Dialoge |
| `line` / `line-strong` | `#23272f` / `#30353f` | Haarlinien |
| `fg` / `fg-muted` / `fg-faint` | `#ececf0` / `#a3a8b3` / `#868c96` | Text (alle ≥ 4,5:1) |
| **`accent`** | **`#b197fc`** | Links, aktive Symbole, Graph-Linie |
| **`accent-fill`** | **`#6d28d9`** | Primärknöpfe, Fortschritt (weiße Schrift ≈ 7:1) |
| `positive` / `negative` / `warning` / `info` | `#3fcf8e` / `#f0616d` / `#f2b84b` / `#5aa9ff` | Nur für Status |

- **Schrift:** Inter 400/500/600 für alles, JetBrains Mono für IDs, IP:Port, Zahlen und die Konsole.
  Typo-Skala 11/12/13/14/16/18/22/28 px.
- **Radien:** 7 px für Knöpfe und Felder, 10 px für Karten und Dialoge, 5 px für Zähler.
- **Regeln:** flache Flächen, kein Glas, keine Verläufe. Pro Bereich genau ein gefüllter
  Akzent-Knopf. Status-Farben nur für Status. Satzanfang groß, außer bei den kleinen
  Abschnittslabels in der Seitenleiste.
- **Layout:** feste Seitenleiste (248 px, einklappbar) mit Abschnitten, Inhaltsbreite max. 1120 px.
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
  exportedFrom (Pterodactyl/Pelican-Kompatibilität).
- `EggVariable`: envName, default, userViewable, userEditable, rules (Zod-ähnliche Regelzeichenkette).

**Server**
- `Server`: uuid, shortId, name, description, ownerId, nodeId, eggId, image, startup, status
  (`installing | install_failed | suspended | restoring | transferring | null`),
  Limits (memory, swap, disk, io, cpu %, threads, oomKiller), featureLimits (databases,
  allocations, backups), primaryAllocationId, crashRestart (an/aus, maximale Anzahl, Backoff),
  logRetentionDays.
- `ServerVariable`: serverId, variableId, value.
- `Subuser`: serverId, userId, `permissions Json`.
- `ServerMetric`: Zeitreihe mit serverId, ts, cpu, mem, disk, netRx, netTx.
- `ActivityLog`: actorId?, apiKeyId?, serverId?, event (`server:power.start`, `files:write` …),
  properties Json, ip, ts.

**Phase 2**
- `Backup`: serverId, uuid, name, adapter (`local | s3`), ignoredFiles, checksum, bytes, locked,
  completedAt.
- `Schedule` und `Task`: Cron-Ausdruck, aktiv, nur wenn online; Aufgaben (Befehl, Power, Backup)
  mit Verzögerung und Reihenfolge.
- `DatabaseHost` und `ServerDatabase`: MySQL/MariaDB-Hosts, Datenbank und Benutzer pro Server.
- `ServerTransfer`: oldNode, newNode, alte und neue Allocations, Status.
- `NotificationTarget`: Discord-Webhook pro Server oder global, Ereignisse (Crash, Offline, Backup
  fehlgeschlagen).
- `Plan` und `Subscription`: Billing-Grundlage, Umfang ist noch offen (siehe offene Fragen).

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

| Gruppe | Rechte |
|---|---|
| `control` | `console.read`, `console.write`, `start`, `stop`, `restart`, `kill` |
| `user` | `create`, `read`, `update`, `delete` |
| `file` | `read`, `read-content`, `create`, `update`, `delete`, `archive`, `sftp` |
| `backup` | `create`, `read`, `delete`, `download`, `restore` |
| `allocation` | `read`, `create`, `update`, `delete` |
| `startup` | `read`, `update`, `docker-image` |
| `database` | `create`, `read`, `update`, `delete`, `view-password` |
| `schedule` | `create`, `read`, `update`, `delete` |
| `settings` | `rename`, `reinstall` |
| `activity` | `read` |
| `logs` | `read`, `download` |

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
1. Ein Admin legt die Node an. Das Panel erzeugt `tokenId` und `token` (32 Byte) und zeigt einen
   Installationsbefehl an.
2. `install-daemon.sh` installiert die Binary und eine systemd-Unit, schreibt
   `/etc/gsp/config.yml` (Panel-URL, Token, Panel-Public-Key) und holt ein Let's-Encrypt-Zertifikat
   für die FQDN der Node (ACME im Daemon über `autocert`).
3. Der Daemon meldet sich beim Panel und lädt beim Start alle Server-Konfigurationen.

**Authentifizierung**

| Richtung | Verfahren |
|---|---|
| Panel → Daemon | `Authorization: Bearer <tokenId>.<token>`, Vergleich in konstanter Zeit |
| Daemon → Panel (`/api/remote/*`) | derselbe Node-Token |
| Browser → Daemon | JWT mit **Ed25519**, signiert mit dem Panel-Private-Key. Der Daemon kennt nur den Public Key, ein kompromittierter Daemon kann also keine Tokens fälschen. Claims: `sub` (User), `server_uuid`, `permissions`, `jti`, `exp` = 10 min. Der Browser erneuert das Token über die WS-Nachricht `auth`, sobald `token expiring` kommt. Gesperrte JTIs (Rechte entzogen, Sub-User entfernt) schickt das Panel an den Daemon. |
| Up- und Downloads | eigenes Einmal-JWT mit Pfad, Ablauf nach 15 min |
| SFTP | Benutzer `<username>.<shortId>`. Der Daemon prüft Passwort oder SSH-Key über `/api/remote/sftp/auth`; das Panel antwortet mit den Rechten. |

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
  - Jeder Pfad wird gegen die Volume-Wurzel aufgelöst und mit `filepath.EvalSymlinks` geprüft.
  - Symlinks, die aus dem Volume zeigen, werden abgelehnt.
  - Alle Operationen laufen über `os.Root` (Go 1.24).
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
- **Editor:** Monaco mit Lazy-Load; Sprache nach Dateiendung (Lua, JSON, YAML, properties, cfg).
  Bis 5 MB im Editor, Speichern mit Strg+S.
- **SFTP** auf Port 2022, siehe Abschnitt 7.

## 11. Eggs

- Import und Export im Pterodactyl-Format (`PTDL_v2`) und im Pelican-Format.
- Mitgelieferte, getestete Eggs: **Garry's Mod**, **Minecraft (Paper, Vanilla)** und
  **FiveM (txAdmin)**.
- Egg-Editor im Admin-Bereich für Docker-Images, Startparameter, Variablen mit Regeln,
  Install-Skript (Monaco) und Konfigurationsdateien.

## 12. Phasen

**Phase 1 – Kern**

0. Monorepo, Tooling, CI (GitHub Actions: Lint, Typecheck, Vitest, `go test`, Build),
   Design-System, Prisma-Schema, Seed.
1. Auth: E-Mail/Passwort, Discord, Verknüpfen, 2FA, Reset, Registrierungsmodus, Sessions,
   Admin-Rollen.
2. Locations, Nodes, Allocation-Pools (Bereiche wie `25565-25600` hinzufügen), Node-Telemetrie.
3. Daemon-Grundgerüst: Konfiguration, TLS, Auth, Docker-Anbindung, Boot-Sync, Installer.
4. Eggs: Editor, Import und Export, Standard-Eggs.
5. Server-Lifecycle, Limits, Härtung, Absturz-Neustart, Sub-User, API-Keys.
6. Konsole, Konsolen-Logs, Live- und historische Graphen.
7. Dateimanager und SFTP.
8. Activity-Log, Härtung, Playwright-E2E, Deployment-Paket, Betriebsdoku.

**Phase 2 – Erweiterungen**

9. Backups (lokal und S3-kompatibel), Wiederherstellen, Sperren.
10. Zeitpläne und Tasks.
11. Datenbank-Hosts und Datenbanken pro Server.
12. Server-Transfer zwischen Nodes.
13. Benachrichtigungen (Discord-Webhooks).
14. Billing (Umfang laut offenen Fragen).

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

## 14. Offene Fragen

1. **Domains:** Unter welcher Domain läuft das Panel (z. B. `panel.deine-domain.de`)? Welche FQDN
   bekommt die Node (z. B. `node1.deine-domain.de`)?
2. **Gleicher Host?** Laufen Panel und Daemon auf demselben Ubuntu-Server? Wie viel RAM, CPU und
   Disk hat er?
3. **Bestehende 4 Server:** Wie laufen die heute (Pterodactyl, Pelican, Screen/systemd, Docker)?
   Sollen sie migriert werden? Wenn ja, baue ich einen Import, der vorhandene Verzeichnisse
   übernimmt.
4. **Billing:** Was ist gemeint?
   a) nur Kontingente und Pakete, die Admins zuweisen, ohne Zahlung;
   b) Stripe- bzw. PayPal-Zahlung mit automatischer Server-Erstellung, Laufzeit und Sperre bei
      Nichtzahlung;
   c) nur eine Schnittstelle für ein externes Shop-System (z. B. WHMCS-ähnlich über API-Keys).
5. **SMTP:** Gibt es schon einen Mailserver oder -anbieter?
6. **Backups:** Reicht lokal auf der Node, oder gibt es ein S3-kompatibles Ziel (z. B. Hetzner
   Object Storage, Backblaze B2)?
7. **Aufbewahrung der Konsolen-Logs:** Sind 14 Tage als Standard in Ordnung?
8. **Farbe:** Passt `#6d28d9` für Knöpfe und `#b197fc` für Text-Akzente, oder soll es noch dunkler
   bzw. röter werden (Richtung `#5b21b6` / `#7e22ce`)?
