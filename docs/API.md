# REST-API (`/api/v1`)

Mit einem API-Schlüssel steuern Skripte, Discord-Bots oder Monitoring das Panel. Der Schlüssel handelt im
Namen seines Kontos, aber nur mit den Scopes, die beim Anlegen gewählt wurden.

## Schlüssel anlegen

**Konto → API-Schlüssel**

- **Name:** wofür der Schlüssel gedacht ist.
- **Gültig bis:** unbegrenzt, 30 Tage, 90 Tage oder 1 Jahr.
- **Erlaubte IP-Adressen:** optional, einzelne Adressen oder Netze in CIDR-Schreibweise (höchstens 20).
  Die Prüfung braucht die echte Client-IP: Hinter einem Reverse-Proxy muss `TRUST_PROXY=true` gesetzt sein
  und der Proxy `X-Forwarded-For` setzen (siehe [BETRIEB.md](BETRIEB.md)). Ohne bekannte IP schlägt jede
  Anfrage mit IP-Liste fehl.
- **Scopes:** was der Schlüssel darf (siehe unten).

Der Schlüssel (`gsp_xxxxxxxx.<geheimer Teil>`) wird nur einmal angezeigt. Gespeichert wird nur ein
SHA-256-Hash des geheimen Teils. Pro Konto gibt es höchstens 25 Schlüssel. Ein gelöschter Schlüssel wirkt
sofort, ebenso das Sperren des Kontos.

## Scopes und wirksame Rechte

| Scope                                             | Bedeutung                                                                 |
| ------------------------------------------------- | ------------------------------------------------------------------------- |
| `account.read`                                    | eigenes Konto lesen                                                       |
| `servers.list`                                    | eigene Server und Server mit Sub-User-Zugang auflisten                    |
| Server-Rechte, z. B. `control.start`, `file.read` | dieselben Namen wie bei Sub-Usern ([ARCHITECTURE.md §5](ARCHITECTURE.md)) |
| `admin.<recht>`, z. B. `admin.users.read`         | Admin-Bereich; nur wählbar, wenn das Konto das Admin-Recht hat            |

- Wirksam ist immer die **Schnittmenge** aus Scopes und den aktuellen Rechten des Kontos. Verliert das Konto
  ein Recht (z. B. als Sub-User), verliert es der Schlüssel auch.
- Ist 2FA für Admins Pflicht, wirken Admin-Scopes erst, wenn das Konto 2FA eingerichtet hat.
- Aktionen über die API erscheinen im Aktivitätsprotokoll wie in der Oberfläche, markiert mit „API“.

## Anfragen

```bash
curl -H "Authorization: Bearer gsp_ab12cd34.geheim" https://panel.example.com/api/v1/servers
```

- Antworten sind JSON. Fehler haben die Form `{"error": "code", "message": "…"}`.
- **Rate-Limit:** 240 Anfragen pro Schlüssel und Minute, danach `429` mit `Retry-After`. Fehlgeschlagene
  Anmeldungen sind auf 30 pro IP und Minute begrenzt.
- Fremde Server sind von nicht vorhandenen nicht zu unterscheiden (`404`).

| Status | Code                                      | Bedeutung                                            |
| ------ | ----------------------------------------- | ---------------------------------------------------- |
| 401    | `unauthorized`, `invalid_key`, `expired`  | kein, falscher oder abgelaufener Schlüssel           |
| 403    | `ip_not_allowed`                          | IP nicht freigegeben                                 |
| 403    | `forbidden`                               | Scope oder Recht fehlt                               |
| 404    | `not_found`                               | Server unbekannt oder nicht sichtbar                 |
| 409    | `server_suspended`, `server_importing`, … | Server ist gesperrt oder wird aus Pelican übernommen |
| 422    | `invalid_body`, `invalid_path`            | Eingabe ungültig                                     |
| 502    | `daemon_unreachable`, `daemon_error`      | Node nicht erreichbar oder Fehler auf der Node       |

## Endpunkte

### Konto

| Methode | Pfad              | Scope          | Antwort                                                       |
| ------- | ----------------- | -------------- | ------------------------------------------------------------- |
| GET     | `/api/v1/account` | `account.read` | Konto, Admin-Rechte, Name und Scopes des benutzten Schlüssels |

### Server

`{id}` ist die Kurz-ID des Servers (8 Zeichen, steht in der Adresse der Serverseite).

| Methode | Pfad                                         | Recht                                          | Beschreibung                                                                       |
| ------- | -------------------------------------------- | ---------------------------------------------- | ---------------------------------------------------------------------------------- |
| GET     | `/api/v1/servers`                            | `servers.list`                                 | Liste mit Rolle (`owner`, `admin`, `subuser`) und wirksamen Rechten                |
| GET     | `/api/v1/servers/{id}`                       | irgendein Server-Recht oder `servers.list`     | Server mit Adresse und Limits                                                      |
| GET     | `/api/v1/servers/{id}/resources`             | wie oben                                       | Zustand, Abstürze, Speicherplatz; letzte Konsolenzeilen mit `control.console.read` |
| POST    | `/api/v1/servers/{id}/power`                 | `control.start` … `control.kill`               | `{"signal": "start" \| "stop" \| "restart" \| "kill"}`, Antwort `204`              |
| POST    | `/api/v1/servers/{id}/command`               | `control.console.write`                        | `{"command": "say Hallo"}`, eine Zeile, höchstens 4000 Zeichen, Antwort `204`      |
| GET     | `/api/v1/servers/{id}/files/list?path=/`     | `file.read`                                    | Verzeichnisinhalt                                                                  |
| GET     | `/api/v1/servers/{id}/files/contents?path=…` | `file.read-content`                            | Textdatei bis 4 MiB                                                                |
| PUT     | `/api/v1/servers/{id}/files/contents?path=…` | `file.update` (bestehend), `file.create` (neu) | Rumpf wird als Datei gespeichert (bis 4 MiB)                                       |
| GET     | `/api/v1/servers/{id}/activity?page=1`       | `activity.read`                                | 50 Einträge pro Seite, `meta` mit `page`, `pageCount`, `total`                     |

### Backups

Hintergrund und Ziele: [`docs/BACKUPS.md`](BACKUPS.md). `{backup}` ist die `id` aus der Liste.

| Methode | Pfad                                             | Recht             | Beschreibung                                                                                                     |
| ------- | ------------------------------------------------ | ----------------- | ---------------------------------------------------------------------------------------------------------------- |
| GET     | `/api/v1/servers/{id}/backups`                   | `backup.read`     | Backups; `meta` mit `limit`, `used`, `busy` und den wählbaren Zielen (`targets`)                                 |
| POST    | `/api/v1/servers/{id}/backups`                   | `backup.create`   | `{"name"?, "ignore"?: ["*.log"], "target"?, "locked"?}`, Antwort `202` mit `id`; Sperren braucht `backup.delete` |
| GET     | `/api/v1/servers/{id}/backups/{backup}`          | `backup.read`     | ein Backup mit `status` (`running`, `successful`, `failed`, `restoring`) und Fortschritt                         |
| DELETE  | `/api/v1/servers/{id}/backups/{backup}`          | `backup.delete`   | löscht beim Ziel; ein laufendes Backup wird abgebrochen. Gesperrte: `409 backup_locked`                          |
| POST    | `/api/v1/servers/{id}/backups/{backup}/lock`     | `backup.delete`   | `{"locked": true}` bzw. `false`, Antwort `204`                                                                   |
| POST    | `/api/v1/servers/{id}/backups/{backup}/restore`  | `backup.restore`  | `{"truncate": false}`, Antwort `202`; der Server muss gestoppt sein                                              |
| GET     | `/api/v1/servers/{id}/backups/{backup}/download` | `backup.download` | `{"url", "expiresIn": 60}`: Einmal-Link direkt zur Node                                                          |

Fehlercodes (`409`): `backups_disabled` (Limit 0), `backup_limit_reached`, `backup_running` (ein Auftrag läuft
schon), `backup_locked`, `backup_not_successful`, `backup_target_unavailable`, `server_suspended`,
`server_installing`, `server_importing`, `server_restoring`. Fehler der Node kommen wie bei den anderen
Endpunkten als `daemon_unreachable`/`daemon_error` (`502`) oder mit ihrem Code (z. B. `server_running`).

### Datenbanken

Hintergrund: [`docs/DATABASES.md`](DATABASES.md). `{database}` ist die `id` aus der Liste.

| Methode | Pfad                                                        | Recht             | Beschreibung                                                                                                       |
| ------- | ----------------------------------------------------------- | ----------------- | ------------------------------------------------------------------------------------------------------------------ |
| GET     | `/api/v1/servers/{id}/databases`                            | `database.read`   | Datenbanken mit Host; `meta` mit `limit` und `hostAvailable`. `?include=password` braucht `database.view-password` |
| POST    | `/api/v1/servers/{id}/databases`                            | `database.create` | `{"name": "darkrp", "remote"?: "%"}`, Antwort `201` mit `id`; der Name bekommt das Präfix `s<id>_`                 |
| POST    | `/api/v1/servers/{id}/databases/{database}/rotate-password` | `database.update` | neues Passwort; mit `database.view-password` in der Antwort, sonst `204`                                           |
| DELETE  | `/api/v1/servers/{id}/databases/{database}`                 | `database.delete` | löscht Datenbank und Benutzer auf dem Host                                                                         |

Fehlercodes: `databases_disabled`, `database_limit_reached`, `no_database_host`, `database_exists` (`409`),
`database_host_unreachable` und `database_host_error` (`502`).

### Zeitpläne

`{schedule}` und `{task}` sind die `id` aus den Listen. `cron` ist ein Objekt
`{"minute", "hour", "dayOfMonth", "month", "dayOfWeek"}`; Uhrzeiten gelten in `Europe/Berlin`.

| Methode | Pfad                                                     | Recht             | Beschreibung                                                                           |
| ------- | -------------------------------------------------------- | ----------------- | -------------------------------------------------------------------------------------- |
| GET     | `/api/v1/servers/{id}/schedules`                         | `schedule.read`   | Zeitpläne mit `lastRunStatus` (`ok`, `failed`, `skipped`), `nextRunAt`, `processing`   |
| POST    | `/api/v1/servers/{id}/schedules`                         | `schedule.create` | `{"name", "cron", "enabled"?: true, "onlyWhenOnline"?: false}`, Antwort `201` mit `id` |
| GET     | `/api/v1/servers/{id}/schedules/{schedule}`              | `schedule.read`   | ein Zeitplan mit seinen Aufgaben (`tasks`)                                             |
| PATCH   | `/api/v1/servers/{id}/schedules/{schedule}`              | `schedule.update` | einzelne Felder wie bei POST, Antwort `204`                                            |
| DELETE  | `/api/v1/servers/{id}/schedules/{schedule}`              | `schedule.delete` | löscht mit allen Aufgaben                                                              |
| POST    | `/api/v1/servers/{id}/schedules/{schedule}/execute`      | `schedule.update` | startet sofort (auch inaktive), Antwort `202`                                          |
| POST    | `/api/v1/servers/{id}/schedules/{schedule}/tasks`        | `schedule.update` | neue Aufgabe am Ende, Antwort `201` mit `id`                                           |
| PUT     | `/api/v1/servers/{id}/schedules/{schedule}/tasks/{task}` | `schedule.update` | ersetzt eine Aufgabe, Antwort `204`                                                    |
| DELETE  | `/api/v1/servers/{id}/schedules/{schedule}/tasks/{task}` | `schedule.update` | löscht eine Aufgabe; die übrigen rücken auf                                            |

Aufgaben: `{"action": "command", "command": "say Neustart"}`, `{"action": "power", "power": "restart"}` oder
`{"action": "backup", "backup": {"ignore"?: ["*.log"], "targetId"?: null}}`, jeweils mit `"timeOffset"?`
(0–900 Sekunden Wartezeit davor) und `"continueOnFailure"?`. Die Aktion der Aufgabe muss der Schlüssel
selbst ausführen dürfen (`control.console.write`, `control.restart` usw., `backup.create`), sonst
`403 task_forbidden`. Weitere Fehlercodes: `schedule_limit_reached`, `task_limit_reached`, `schedule_running`,
`schedule_has_no_tasks` (`409`) und `backup_target_not_found` (`422`).

Beispiel: Server neu starten und eine Meldung senden

```bash
KEY="gsp_ab12cd34.geheim"
curl -X POST -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" \
  -d '{"command":"say Neustart in 1 Minute"}' https://panel.example.com/api/v1/servers/1a2b3c4d/command
curl -X POST -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" \
  -d '{"signal":"restart"}' https://panel.example.com/api/v1/servers/1a2b3c4d/power
```

### Admin

| Methode | Pfad                                  | Scope                | Beschreibung                             |
| ------- | ------------------------------------- | -------------------- | ---------------------------------------- |
| GET     | `/api/v1/admin/servers?page=1&query=` | `admin.servers.read` | alle Server, 25 pro Seite                |
| GET     | `/api/v1/admin/nodes`                 | `admin.nodes.read`   | Nodes mit Belegung und letztem Verbrauch |
| GET     | `/api/v1/admin/users?page=1&query=`   | `admin.users.read`   | Nutzer, 25 pro Seite                     |

Weitere Endpunkte (Zeitpläne, Datenbanken) kommen mit den Schritten der Phase 2 dazu; ihre Scopes gibt es
schon, sodass bestehende Schlüssel sie dann ohne Änderung nutzen können.
