# Server-Transfer zwischen Nodes

Ein Server zieht mit seinen Dateien und lokalen Backups auf eine andere Node. Admins starten den Transfer
unter **Admin → Server → (Server) → Transfer** (Recht `servers.manage`).

## Ablauf

1. Ziel-Node und die Ports wählen, unter denen der Server dort erreichbar sein soll (primäre Allocation und
   beliebig viele weitere aus den freien Allocations der Ziel-Node). Das Panel prüft RAM und Speicherplatz
   der Ziel-Node wie beim Anlegen.
2. Der Server wird gestoppt (Stoppbefehl des Eggs, danach SIGTERM, zuletzt Kill) und bleibt bis zum Ende
   gesperrt: kein Start, keine Dateien, kein SFTP, keine Backups, keine Neuinstallation.
3. Die bisherige Node packt die Dateien als `tar.gz` und schickt sie zusammen mit allen **lokalen**
   Backups direkt an die Ziel-Node. Backups auf S3, SFTP, OneDrive, Google Drive oder Dropbox bleiben, wo
   sie sind, und funktionieren nach dem Transfer weiter.
4. Die Ziel-Node entpackt, prüft jede Datei über SHA-256 und meldet das Ergebnis an das Panel.
5. Erst dann wechselt der Server im Panel die Node und die Allocations; die alten Ports werden frei und
   der Server wird auf der bisherigen Node gelöscht. Ein vorher gesperrter Server bleibt gesperrt.

Der Fortschritt steht auf der Transfer-Seite. Scheitert ein Schritt oder bricht ein Admin ab, bleibt der
Server unverändert auf der bisherigen Node und wird dort wieder freigegeben; was auf der Ziel-Node schon
angekommen war, wird gelöscht. Der Verlauf zeigt alle Transfers mit Fehlermeldung.

Ist eine Node beim Aufräumen nicht erreichbar, merkt sich das Panel das und versucht es bei jedem Aufruf
der Transfer-Seite erneut („Eine Node ist noch nicht aufgeräumt“). Meldet sich eine Node während eines
Transfers zwei Minuten lang nicht, fragt das Panel beide Nodes nach dem Stand und schließt den Transfer
passend ab.

## Voraussetzungen

- Beide Daemons laufen in einer Version mit Transfer-Unterstützung.
- Die bisherige Node muss die Ziel-Node unter der Adresse erreichen, die im Panel für sie eingetragen ist
  (FQDN, Protokoll und Port wie in der Node-Konfiguration). Der Transfer läuft direkt von Node zu Node,
  nicht über das Panel. Bei HTTPS mit eigenem Zertifikat muss die Quell-Node der Zertifizierungsstelle
  vertrauen.
- Ein Reverse-Proxy vor der Ziel-Node darf große Anfragen nicht begrenzen und lange Uploads nicht
  abbrechen: Apache `LimitRequestBody 0` und `ProxyTimeout` (siehe `deploy/apache/gsp-node.conf.example`),
  nginx `client_max_body_size 0` und `proxy_request_buffering off`. Caddy begrenzt nicht.
- Auf der Ziel-Node muss Platz für Dateien und lokale Backups sein; das Archiv wird beim Empfang direkt
  entpackt, nicht zwischengespeichert.

## Was nicht mitkommt

- Datenbanken auf Datenbank-Hosts bleiben, wo sie sind. Liegt der Host im selben Netz wie die alte Node,
  muss der Gameserver ihn von der neuen Node aus erreichen können.
- Adresse und Port ändern sich auf die gewählten Allocations; Spieler brauchen die neue Adresse.

## Technik

Ablauf zwischen Panel und Daemons, Fehlercodes und Zustände: [`ARCHITECTURE.md`](ARCHITECTURE.md),
Abschnitt 30.
