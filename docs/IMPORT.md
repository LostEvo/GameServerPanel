# Umzug aus anderen Panels

Diese Anleitung beschreibt den Import aus einem bestehenden Pelican- oder Pterodactyl-Panel
(ARCHITECTURE.md §15, §25 und §36). Beide haben dieselbe Application-API; das Panel erkennt beim Auslesen,
welches antwortet. Die Server behalten UUID, Ports, Limits, Startbefehl, Variablen, Sub-User und Dateien.
Bis zum Abschluss kann jeder Server einzeln ins alte Panel zurück. Wo unten „Pelican“ steht, gilt dasselbe
für Pterodactyl.

**PufferPanel, Root-Server und andere Panels** haben einen eigenen Weg über SFTP, siehe
[Abschnitt 7](#7-pufferpanel-und-beliebige-server-sftp).

## Überblick

1. Den Daemon dieses Panels **zusätzlich** zu Wings auf jedem Pelican-Host installieren.
2. Pelican bzw. Pterodactyl auslesen (Admin → Import).
3. In der Vorschau Nodes und Eggs zuordnen und die Server auswählen.
4. Übernehmen: Nutzer, Eggs und Server werden angelegt. Die Server stehen auf „Wird importiert“.
5. Je Server: den Server in Pelican stoppen und hier „Dateien übernehmen“ klicken.
6. Wenn alle Server laufen: „Import abschließen“, danach Wings und Pelican entfernen.

## 1. Daemon neben Wings

Wings und der Daemon laufen während des Umzugs nebeneinander. Damit sie sich nicht ins Gehege kommen:

| Dienst       | Wings                                                          | Daemon (während des Umzugs) | Daemon (danach)        |
| ------------ | -------------------------------------------------------------- | --------------------------- | ---------------------- |
| API          | 8080                                                           | 8443                        | 8443                   |
| SFTP         | 2022                                                           | **2023**                    | 2022                   |
| Server-Daten | `/var/lib/pelican/volumes` bzw. `/var/lib/pterodactyl/volumes` | `/var/lib/gsp/volumes`      | `/var/lib/gsp/volumes` |
| Container    | `<uuid>`                                                       | `gsp-<uuid>`                | `gsp-<uuid>`           |

- Node im Panel anlegen (BETRIEB.md, „Node einrichten“) und dort den **SFTP-Port 2023** eintragen.
  In `/etc/gsp/config.yml` steht dann `sftp.port: 2023`.
- Läuft das Pelican-Panel per nginx auf 80/443 auf demselben Host, übernimmt Caddy beide Domains:
  nginx auf einen anderen Port legen (z. B. 8081) und in Caddy einen Eintrag für die Pelican-Domain mit
  `reverse_proxy 127.0.0.1:8081` anlegen. So bleibt Pelican bis zum Ende erreichbar.
- Steht der Daemon hinter Caddy (`behind_proxy`), lauscht er auf `127.0.0.1:8443`. Port 8080 bleibt Wings.

Der Daemon liest die Dateien aus `/var/lib/pelican/volumes` (`import.pelican_volumes` in `config.yml`)
und, falls ein Server dort fehlt, aus `/var/lib/pterodactyl/volumes` (`import.pterodactyl_volumes`). Beim
Zurückgeben landen sie wieder im Ordner, aus dem sie kamen. Die systemd-Unit gibt beide Pfade frei
(`ReadWritePaths=-/var/lib/pelican -/var/lib/pterodactyl`).

### Verschieben oder kopieren

systemd bindet jeden Pfad in `ReadWritePaths` einzeln ein. Für den Kernel sind `/var/lib/pelican` und
`/var/lib/gsp` dann verschiedene Mounts, auch wenn sie auf derselben Platte liegen. Der Daemon **kopiert**
die Dateien deshalb (Rechte, Zeiten und symbolische Links bleiben erhalten) und löscht danach das Original.
Bei großen Servern dauert das entsprechend. Sofortiges Verschieben ist mit einem Drop-in möglich, das
`/var/lib` als Ganzes freigibt:

```bash
sudo systemctl edit gsp-daemon
```

```ini
[Service]
ReadWritePaths=/var/lib
```

```bash
sudo systemctl restart gsp-daemon
```

Nach dem Umzug das Drop-in wieder entfernen (`sudo systemctl revert gsp-daemon`).

## 2. Pelican oder Pterodactyl auslesen

- In Pelican unter **Admin → API-Schlüssel** einen Application-Schlüssel (`papp_…`) mit Lesezugriff auf
  Nutzer, Nodes, Allocations, Eggs und Server anlegen. In Pterodactyl unter **Admin → Application API**
  einen Schlüssel (`ptla_…`) mit Lesezugriff auf Users, Nodes, Allocations, Nests, Eggs und Servers.
- Hier unter **Admin → Import** die Adresse des alten Panels und den Schlüssel eingeben.
  Der Schlüssel wird nur zum Auslesen benutzt und nicht gespeichert.
- **Passwörter (optional):** Die API liefert keine Passwort-Hashes. Wer sie übernehmen will, liest sie aus
  der Pelican-Datenbank und fügt die Ausgabe in das Feld ein:

  ```bash
  mysql -N panel -e "SELECT email, password FROM users;"
  ```

  Übernommen werden nur bcrypt-Hashes. Beim ersten Login stellt das Panel sie auf argon2id um. Die Liste
  wird bis zum Übernehmen bzw. Verwerfen der Vorschau gespeichert und danach gelöscht. Nutzer ohne Hash
  setzen ihr Passwort über „Passwort vergessen“.

## 3. Vorschau

- **Nodes:** Jede Pelican-Node der Node hier zuordnen, die auf demselben Rechner läuft. Die Dateien
  werden lokal verschoben, nicht über das Netz übertragen.
- **Eggs:** Ein vorhandenes Egg verwenden (gleiche UUID oder gleicher Name wird vorgeschlagen, Variablen
  werden über den Umgebungsnamen zugeordnet) oder den Export aus Pelican 1:1 in die Kategorie „Pelican“
  übernehmen. Pterodactyl hat keinen Egg-Export in der API: Das Panel setzt die Egg-Datei (PTDL_v2) aus
  den Angaben des Nests zusammen, löst dabei die Vererbung („Copy Settings From“, „Copy Script From“) auf
  und übernimmt sie in die Kategorie „Pterodactyl“.
- **Server:** Fehler (rot) verhindern das Übernehmen, z. B. ein bereits vergebener Port oder ein Egg ohne
  Zuordnung. Hinweise (gelb) nicht, z. B. Variablen, die das Ziel-Egg nicht kennt.
- **Nutzer:** Zuordnung über die E-Mail-Adresse, fehlende werden angelegt (Sprache aus Pelican).
  Admin-Rechte aus Pelican werden **nicht** übernommen.
- Sub-User-Rechte werden übersetzt (z. B. `control.console` → Konsole lesen und schreiben, Logs lesen);
  Rechte ohne Entsprechung (`mount.*`, `settings.change-icon`) entfallen und erscheinen als Hinweis.

Jede Änderung wird sofort gespeichert und die Vorschau neu berechnet.

## 4. Übernehmen

„Übernehmen“ legt alles in einer Transaktion an. Die Server bekommen den Status „Wird importiert“:
Konsole, Dateien, SFTP, Power-Aktionen und Neuinstallation sind gesperrt. In Pelican ändert sich nichts,
die Server laufen dort weiter.

## 5. Dateien je Server

1. Den Server **in Pelican stoppen**. Der Daemon lehnt den Umzug ab, solange der Pelican-Container läuft.
2. In der Import-Übersicht „Dateien übernehmen“ klicken.
3. Der Daemon verschiebt `/var/lib/pelican/volumes/<uuid>` nach `/var/lib/gsp/volumes/<uuid>` und setzt die
   Besitzrechte auf den Container-Nutzer. Den Fortschritt zeigt die Übersicht.
4. Danach gibt das Panel den Server frei (war er in Pelican gesperrt, bleibt er gesperrt). Er startet hier
   auf denselben Ports.

**Zurück zu Pelican:** Den Server hier stoppen und „Zurück zu Pelican“ klicken. Die Dateien gehen nach
`/var/lib/pelican/volumes/<uuid>` zurück, der Server steht wieder auf „Wird importiert“ und kann in Pelican
gestartet werden.

Wird der Daemon während eines Umzugs neu gestartet, räumt er beim Start auf: Eine halbe Kopie wird
gelöscht (das Original ist noch vollständig), ein unterbrochenes Löschen des Originals wird fortgesetzt.
Danach dieselbe Aktion erneut auslösen.

## 6. Abschließen und Pelican entfernen

„Import abschließen“ ist möglich, wenn bei allen Servern die Dateien auf der Node liegen (nicht benötigte
Server vorher hier löschen). Danach gibt es keinen Rückweg mehr. Dann:

1. Wings stoppen und entfernen:

   ```bash
   sudo systemctl disable --now wings
   ```

2. Das Pelican-Panel und seine Datenbank entfernen (nach einer letzten Sicherung).
3. SFTP auf 2022 umstellen: in der Node den SFTP-Port auf 2022 setzen, die neue `config.yml` übernehmen
   und den Daemon neu starten:

   ```bash
   sudo systemctl restart gsp-daemon
   ```

4. Die Freigabe in der Firewall von 2023 auf 2022 ändern und, falls angelegt, das Drop-in aus Abschnitt 1
   entfernen.

## 7. PufferPanel und beliebige Server (SFTP)

PufferPanel hat ein eigenes Vorlagen-Format statt Eggs, und bei Root-Servern oder Hostern gibt es gar kein
Panel zum Auslesen. Dafür holt der Dateimanager die Dateien per SFTP direkt in einen Server dieses Panels:

1. Den Server hier anlegen (Admin → Server → Server anlegen) mit dem passenden Egg, Ports und Speicher.
   Die Installation läuft wie gewohnt; die übernommenen Dateien kommen danach dazu bzw. ersetzen gleichnamige.
2. Den Server im alten Panel stoppen, damit sich die Dateien während der Übertragung nicht ändern.
3. Im neuen Server unter **Dateien → „Von Server holen“** die Herkunft wählen:

   | Herkunft                         | Port | Anmeldung                                              |
   | -------------------------------- | ---- | ------------------------------------------------------ |
   | PufferPanel                      | 5657 | `E-Mail#Server-ID` und Passwort des PufferPanel-Kontos |
   | Pterodactyl oder Pelican (Wings) | 2022 | `Benutzername.Server-ID` und Passwort des Panel-Kontos |
   | Beliebiger Server                | 22   | SSH-Benutzer mit Passwort oder privatem Schlüssel      |

   Die Server-ID steht bei PufferPanel in der Adresse des Servers (8 Zeichen), bei Wings sind es die ersten
   8 Zeichen der UUID. Als Ordner bei PufferPanel und Wings `/` angeben; bei einem beliebigen Server den
   Ordner des Spieleservers (leer = Startordner nach der Anmeldung).

4. Den Fortschritt unter **Aufträge** verfolgen; danach den Server starten.

Hinweise:

- Die Zugangsdaten gehen nur an den Daemon und werden nicht gespeichert. Im Aktivitätsprotokoll stehen
  Benutzer, Host und Ordner, nicht das Passwort.
- Optional den Fingerabdruck des Host-Schlüssels (`SHA256:…`) angeben; weicht er ab, bricht der Import ab.
  Bei einem Linux-Server zeigt ihn `ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub`.
- Adressen im lokalen Netz (z. B. `127.0.0.1` oder `192.168.…`) dürfen nur Admins mit dem Recht
  „Server verwalten“ angeben, damit Nutzer über die Node keine internen Dienste erreichen. Liegt das alte
  Panel auf demselben Rechner, ist das also möglich.
- Symbolische Links, Sonderdateien und Pfade der Denylist des Eggs werden übersprungen (die Zahl steht beim
  Auftrag). Vorab prüft der Daemon, ob der Speicherplatz des Servers reicht.
- Der Daemon braucht dafür API-Version 6 (Admin → Updates).
