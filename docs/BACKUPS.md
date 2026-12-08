# Backups

Server-Backups sind `tar.gz`-Archive aller Dateien eines Servers. Der Daemon packt sie und schreibt sie
direkt zum Ziel. Das Panel verwaltet nur die Ziele und die Liste der Backups. Wohin gesichert wird,
legt ein Admin unter **Admin → Backup-Ziele** fest.

| Typ           | Wohin                                                                 | Anmeldung                         |
| ------------- | --------------------------------------------------------------------- | --------------------------------- |
| Lokal (Node)  | `/var/lib/gsp/backups/<uuid>.tar.gz` auf der Node des Servers         | keine                             |
| S3-kompatibel | AWS S3, Hetzner Object Storage, Backblaze B2, MinIO, Cloudflare R2, … | Access Key und Secret             |
| SFTP          | z. B. Hetzner Storage Box oder ein eigener Server                     | Passwort oder privater Schlüssel  |
| OneDrive      | OneDrive privat oder OneDrive for Business                            | „Mit Microsoft verbinden“ (OAuth) |
| Google Drive  | „Meine Ablage“ des verbundenen Kontos                                 | „Mit Google verbinden“ (OAuth)    |
| Dropbox       | Dropbox des verbundenen Kontos                                        | „Mit Dropbox verbinden“ (OAuth)   |

Die Cloud-Ziele laufen über die rclone-Bibliothek, die im Daemon eingebaut ist. Auf dem Host muss dafür
nichts installiert werden.

## Grundbegriffe

- **Standardziel:**
  - Neue Backups gehen dorthin, wenn der Nutzer kein anderes Ziel wählt.
  - Bei der Installation legt das Panel das Ziel „Lokal (Node)“ an und macht es zum Standard.
  - Das Standardziel muss nutzbar sein: OAuth-Ziele also erst verbinden, dann zum Standard machen.
- **Limit pro Server:**
  - Das Limit steht beim Server unter „Backups“ (bei übernommenen Servern kommt es aus Pelican).
  - 0 heißt: keine Backups.
  - Laufende und erfolgreiche Backups zählen mit, fehlgeschlagene nicht.
- **Aufbewahrung pro Ziel:**
  - Höchstzahl und/oder Höchstalter in Tagen.
  - Die Regel gilt pro Server. Nach jedem erfolgreichen Backup löscht das Panel ältere Backups dieses
    Servers auf diesem Ziel.
  - Gesperrte Backups bleiben, das neueste erfolgreiche immer.
- **Sperren:**
  - Gesperrte Backups lassen sich weder löschen noch automatisch aufräumen.
  - Sperren und Entsperren braucht das Recht „Backups löschen“.
- **Ausnahmen:**
  - Pro Backup kann man Muster wie in `.gitignore` angeben, eine pro Zeile (z. B. `*.log` oder `cache/`).
  - Die Dateisperren des Eggs gelten für Backups nicht: Ein Backup enthält alles.
- **Zurückspielen:**
  - Der Server muss gestoppt sein. Bis zum Ende ist er gesperrt: kein Start, kein Dateimanager, kein SFTP.
  - Die Prüfsumme (SHA-256) wird vor dem Entpacken geprüft.
  - Mit „Vorher alle Dateien löschen“ verschwinden auch Dateien, die es beim Backup noch nicht gab.
- **Herunterladen:**
  - Der Browser lädt direkt von der Node, über einen Einmal-Link, der 60 Sekunden gilt.
  - Bei Cloud-Zielen streamt der Daemon das Backup vom Ziel durch.
- **Löschen eines Servers:** Das Panel löscht vorher seine Backups bei allen Zielen (auch lokale).

Rechte für Sub-User und API-Schlüssel: `backup.create`, `backup.read`, `backup.download`,
`backup.restore`, `backup.delete`.

## Lokal

Nichts einzurichten. Plane genug Platz auf der Node ein, mindestens so viel wie die Server belegen mal
die Zahl der aufbewahrten Backups. Fällt die Platte aus, sind lokale Backups mit verloren. Für echte
Sicherheit zusätzlich ein externes Ziel nutzen.

## S3-kompatibel

1. Beim Anbieter einen Bucket anlegen. Das Panel legt keine Buckets an.
2. Einen Zugangsschlüssel erzeugen, der in diesem Bucket lesen, schreiben und löschen darf.
3. Im Panel: Typ „S3-kompatibel“.
   - Anbieter:
     - AWS-S3: „AWS“, Endpunkt leer lassen, Region z. B. `eu-central-1`.
     - Alle anderen: „Anderer“ mit dem Endpunkt des Anbieters.
   - Endpunkte von gängigen Anbietern:
     - Hetzner: `https://fsn1.your-objectstorage.com` (bzw. `nbg1`, `hel1`), Region `fsn1`.
     - Backblaze B2: `https://s3.eu-central-003.backblazeb2.com` (steht beim Bucket).
     - MinIO: Anbieter „Minio“, Endpunkt des eigenen Servers.
     - Cloudflare R2: Anbieter „Cloudflare“, Endpunkt `https://<account-id>.r2.cloudflarestorage.com`.
4. Ordner ist optional; Backups liegen dann unter `<bucket>/<ordner>/<uuid>.tar.gz`.

Große Backups lädt der Daemon als Multipart-Upload hoch, ohne Zwischenkopie auf der Node.

## SFTP

Host, Port, Benutzer und entweder Passwort oder privaten Schlüssel (PEM/OpenSSH, ohne Passphrase)
eintragen.

Für eine Hetzner Storage Box:

- Host: `uXXXXX.your-storagebox.de`
- Port: `23`
- SSH-Unterstützung in der Konsole der Storage Box einschalten.

**Hinweis:** Der Host-Schlüssel des SFTP-Servers wird nicht geprüft. Nutze SFTP-Ziele über vertrauenswürdige
Netze oder ein VPN, wenn ein Angreifer die Verbindung umleiten könnte. Der Daemon führt auf dem SFTP-Server
keine Befehle aus; Prüfsummen bildet er selbst.

## OneDrive

Einmalig wird eine kostenlose App-Registrierung in Microsoft Entra gebraucht. Das geht mit jedem
Microsoft-Konto, auch einem privaten.

1. <https://entra.microsoft.com> öffnen, dann **Anwendungen → App-Registrierungen → Neue Registrierung**.
   - Name: z. B. `GameServerPanel Backups`.
   - Unterstützte Kontotypen:
     - Privates OneDrive: **„Konten in einem beliebigen Organisationsverzeichnis und persönliche
       Microsoft-Konten“**.
     - Nur OneDrive for Business der eigenen Firma: „Nur Konten in diesem Organisationsverzeichnis“
       genügt nicht, weil das Panel den gemeinsamen Endpunkt `common` nutzt. Wähle auch hier die
       Variante mit beliebigem Organisationsverzeichnis.
   - Umleitungs-URI: Plattform **Web**, Adresse aus dem Panel kopieren (Feld „Redirect-URI“ beim neuen
     Ziel), z. B. `https://panel.example.com/api/backup-targets/oauth/callback`.
2. Auf der Übersichtsseite der App die **Anwendungs-ID (Client)** kopieren.
3. **Zertifikate & Geheimnisse → Neuer geheimer Clientschlüssel.**
   - Ablauf wählen (höchstens 24 Monate).
   - Den **Wert** kopieren, nicht die Geheimnis-ID. Er wird nur einmal angezeigt.
4. **API-Berechtigungen:** Microsoft Graph, delegiert: `Files.ReadWrite`, `User.Read` und
   `offline_access`. `User.Read` ist meist schon da. Eine Administratorzustimmung ist für private Konten
   nicht nötig.
5. Im Panel unter **Admin → Backup-Ziele → Neues Ziel**:
   - Typ „OneDrive“ wählen.
   - Anwendungs-ID und geheimen Clientschlüssel eintragen.
   - Ordner eintragen (z. B. `gsp-backups`).
   - Anlegen.
6. Auf der Seite des Ziels **„Mit Microsoft verbinden“** klicken und mit dem Konto anmelden, dessen
   OneDrive die Backups aufnehmen soll. Danach zeigt das Panel das verbundene Konto.

Was dabei passiert:

- Das Panel speichert das Token verschlüsselt.
- Der Daemon erneuert es selbst und meldet das neue Token an das Panel zurück.
- Läuft der geheime Clientschlüssel ab, einen neuen anlegen, im Ziel eintragen und neu verbinden.

OneDrive kennt die Größe eines Uploads gern vorab. Der Daemon legt das Archiv deshalb kurz in
`/var/lib/gsp/tmp` ab und lädt es dann hoch. Dort muss so viel Platz frei sein wie das größte Backup.

## Google Drive

1. In der [Google Cloud Console](https://console.cloud.google.com) ein Projekt anlegen und die
   **Google Drive API** aktivieren.
2. **OAuth-Zustimmungsbildschirm:**
   - Typ „Extern“.
   - App-Name und E-Mail eintragen.
   - Bereich `.../auth/drive.file` hinzufügen.
   - Unter „Testnutzer“ das eigene Google-Konto eintragen. Alternativ die App veröffentlichen; im
     Teststatus laufen Tokens nach 7 Tagen ab.
3. **Anmeldedaten → OAuth-Client-ID:**
   - Typ „Webanwendung“.
   - Autorisierte Weiterleitungs-URI: die Redirect-URI aus dem Panel.
4. Client-ID und Clientschlüssel im Panel eintragen und das Ziel anlegen. Danach **„Mit Google
   verbinden“** klicken.

Das Panel fragt nur den Bereich `drive.file` an: Es sieht ausschließlich Dateien, die es selbst angelegt
hat, nicht den Rest der Ablage.

## Dropbox

1. In der [Dropbox App Console](https://www.dropbox.com/developers/apps) eine App anlegen:
   - API „Scoped access“.
   - Zugriff „App folder“ (empfohlen, nur ein eigener Ordner) oder „Full Dropbox“.
2. Unter **Permissions** einschalten:
   - `files.content.write`
   - `files.content.read`
   - `files.metadata.read`
   - `account_info.read`
3. Unter **Settings → OAuth 2 → Redirect URIs** die Redirect-URI aus dem Panel eintragen.
4. App Key und App Secret im Panel eintragen und das Ziel anlegen. Danach **„Mit Dropbox verbinden“**
   klicken.

## Wenn etwas schiefgeht

| Meldung                                                          | Ursache und Lösung                                                                                             |
| ---------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| „Die Node ist nicht erreichbar“                                  | Daemon läuft nicht oder ist von der Panel-Seite aus nicht erreichbar.                                          |
| „Die Node konnte die Backup-Daten nicht abrufen“                 | Der Daemon erreicht das Panel nicht: `panel_url` in `/etc/gsp/config.yml` prüfen.                              |
| Backup „Fehlgeschlagen“ mit Meldung des Ziels                    | Zugangsdaten, Bucket oder Rechte beim Ziel prüfen; die Meldung kommt direkt von rclone.                        |
| „Abgebrochen: Die Node kennt den Auftrag nicht …“                | Der Daemon wurde während des Backups neu gestartet. Backup erneut starten; Reste löscht der Daemon beim Start. |
| „Der Anbieter hat kein dauerhaftes Token …“                      | Beim Anbieter den Zugriff der App entfernen (Konto → Apps) und neu verbinden.                                  |
| „Die gespeicherten Zugangsdaten lassen sich nicht entschlüsseln“ | `APP_KEY` wurde geändert. Zugangsdaten neu eintragen bzw. neu verbinden.                                       |

## Technik (Kurzfassung)

- Panel → Daemon: `POST /api/servers/{uuid}/backups {backup}` startet, `POST …/{backup}/restore
{truncate}` spielt zurück, `DELETE …/{backup}` löscht beim Ziel (bricht ein laufendes Anlegen ab).
- Daemon → Panel:
  - `GET /api/remote/backups/{uuid}` liefert Ziel (Typ, Ordner, rclone-Optionen) und Ausnahmen.
  - `POST /api/remote/backups/{uuid}` meldet Ergebnis, Prüfsumme und Größe.
  - `POST …/restore` meldet das Ergebnis der Wiederherstellung.
  - `POST …/target` meldet erneuerte OAuth-Tokens.
- Zugangsdaten liegen nur im Panel (AES-256-GCM mit `APP_KEY`). Der Daemon bekommt sie pro Auftrag und
  speichert sie nicht.
- rclone-Optionen, die Befehle ausführen oder lokale Dateien lesen könnten (`ssh`, `key_file`,
  `service_account_file`, `env_auth`, …), lehnt der Daemon ab.
- Pro Server läuft höchstens ein Auftrag. Was der Daemon nach einem Neustart nicht mehr kennt, markiert das
  Panel nach 2 Minuten als abgebrochen.
