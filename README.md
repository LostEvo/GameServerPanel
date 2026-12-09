<p align="center"><img src="docs/assets/caracal-logo.png" alt="Caracal" width="360"></p>

# Caracal

Panel zur Verwaltung von Game-Servern (Garry's Mod, Minecraft, FiveM u. a.) auf eigenen Linux-Hosts.
Es besteht aus einem Next.js-Panel, einem Hintergrund-Worker und einem Go-Daemon auf jeder Node, der
die Docker-Container steuert.

Architektur und Ausbauplan: [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) · Design-System: [`docs/DESIGN.md`](docs/DESIGN.md) ·
Betrieb auf einem eigenen Server: [`docs/BETRIEB.md`](docs/BETRIEB.md)

## Schnellstart

Auf einem frischen Ubuntu- oder Debian-Server, dessen Domain per A-Record auf ihn zeigt:

```bash
curl -fsSL https://raw.githubusercontent.com/LostEvo/GameServerPanel/main/deploy/install.sh | sudo bash
```

Der Installer fragt nach Domain und E-Mail-Adresse, installiert Docker und startet das Panel. Alles Weitere
(Admin-Konto, erste Node, Installation des Daemons) läuft danach im Browser unter `https://<Domain>/setup`.

## Aufbau

| Pfad              | Inhalt                                                                               |
| ----------------- | ------------------------------------------------------------------------------------ |
| `apps/panel`      | Next.js 16 (App Router), Tailwind CSS 4, Radix/shadcn-Komponenten, next-intl (DE/EN) |
| `apps/worker`     | BullMQ-Worker: Aufräumen, Node-Telemetrie (minütlich), Verdichtung der Messwerte     |
| `packages/db`     | Prisma 7 (MariaDB), Schema, Migrationen, Seed                                        |
| `packages/shared` | Rechte, Einstellungen, Validierung, Formatierung; serverseitig Krypto und Passwörter |
| `packages/config` | Gemeinsame TypeScript- und ESLint-Konfiguration                                      |
| `daemon`          | Go-Daemon für die Nodes: Docker-Server, Konsole, Dateien, SFTP, Messwerte            |
| `deploy/`         | Compose-Dateien für Entwicklung und Betrieb, Caddy, Sicherung, Daemon-Installer      |
| `e2e`             | Playwright-Browser-Tests ([`e2e/README.md`](e2e/README.md))                          |

## Lokale Entwicklung

Voraussetzungen: Node.js ≥ 22.12, pnpm 10, Docker (für MariaDB und Redis), Go 1.26 (nur für den Daemon).

```bash
pnpm install
```

```bash
docker compose -f deploy/docker-compose.dev.yml up -d
```

```bash
cp .env.example .env
```

In `.env` `APP_KEY` (`openssl rand -base64 32`) und `AUTH_SECRET` (`openssl rand -base64 48`) setzen, dann:

```bash
pnpm db:deploy
```

```bash
SEED_ADMIN_EMAIL=admin@example.com SEED_ADMIN_USERNAME=admin SEED_ADMIN_PASSWORD='ein-langes-passwort' pnpm db:seed
```

```bash
pnpm dev
```

Das Panel läuft unter http://localhost:3000, der Health-Check unter http://localhost:3000/api/health.

Der Seed legt außerdem die mitgelieferten Eggs an (Minecraft Paper und Vanilla, Garry's Mod, FiveM mit txAdmin).
Weitere Eggs importierst du unter Admin → Eggs aus Pterodactyl- oder Pelican-Dateien.

Umzug aus Pelican oder Pterodactyl (Nutzer, Eggs, Server mit Dateien) sowie aus PufferPanel oder von beliebigen Servern per SFTP: [`docs/IMPORT.md`](docs/IMPORT.md).

REST-API mit API-Schlüsseln für Skripte und Bots: [`docs/API.md`](docs/API.md).

Backups lokal, nach S3, SFTP, OneDrive, Google Drive oder Dropbox: [`docs/BACKUPS.md`](docs/BACKUPS.md).
Datenbanken für Gameserver auf eigenen MariaDB/MySQL-Hosts: [`docs/DATABASES.md`](docs/DATABASES.md).
Server zwischen Nodes umziehen: [`docs/TRANSFERS.md`](docs/TRANSFERS.md).
Discord-Benachrichtigungen bei Absturz, Backup-Fehlern und Node-Ausfall: [`docs/NOTIFICATIONS.md`](docs/NOTIFICATIONS.md).

GitHub-Repositories mit einem Server verbinden (Stand wird bei jedem Start geholt): [`docs/GITHUB.md`](docs/GITHUB.md).

Panel und Nodes per Skript oder Klick aktualisieren (`deploy/update.sh`, Admin → Updates): [`docs/UPDATES.md`](docs/UPDATES.md).
Zeitpläne führen Befehle, Power-Aktionen und Backups per Cron aus; dafür muss der Worker laufen.

Statt `db:seed` kannst du dich auch unter `/register` registrieren: Der erste Nutzer wird automatisch Root-Admin.
Discord-Login ist optional, die Einrichtung steht in [docs/DISCORD.md](docs/DISCORD.md).

Ohne SMTP-Server funktioniert alles: Passwort-Resets und Einrichtungslinks erzeugen Admins unter
**Nutzer → Nutzer öffnen → Passwort-Link erzeugen** und geben sie selbst weiter.

## Befehle

| Befehl                                       | Wirkung                                                                          |
| -------------------------------------------- | -------------------------------------------------------------------------------- |
| `pnpm dev`                                   | Panel und Worker im Entwicklungsmodus                                            |
| `pnpm build`                                 | Produktions-Build aller Pakete                                                   |
| `pnpm lint` / `pnpm typecheck` / `pnpm test` | Prüfungen über alle Pakete (Turborepo)                                           |
| `pnpm format` / `pnpm format:check`          | Prettier                                                                         |
| `pnpm db:migrate`                            | Neue Migration aus Schemaänderungen erzeugen (Entwicklung)                       |
| `pnpm db:deploy`                             | Vorhandene Migrationen anwenden                                                  |
| `pnpm db:seed`                               | Standard-Einstellungen, Standard-Eggs und ersten Root-Admin anlegen (idempotent) |
| `pnpm daemon:build` / `pnpm daemon:test`     | Daemon-Binary bauen bzw. Go-Tests ausführen                                      |
| `pnpm e2e`                                   | Playwright-Browser-Tests gegen das gebaute Panel (Anleitung in `e2e/README.md`)  |

Der Worker-Integrationstest (`apps/worker`) läuft gegen die Datenbank aus `DATABASE_URL` und wird
übersprungen, wenn keine gesetzt ist.

Den Daemon auf einer Node einrichten: [docs/DAEMON.md](docs/DAEMON.md).
