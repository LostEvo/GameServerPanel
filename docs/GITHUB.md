# GitHub-Repositories mit einem Server verbinden

Ein Server kann bis zu 10 GitHub-Repositories haben. Vor **jedem Start oder Neustart** holt die Node den
aktuellen Stand eines Branches oder Tags in einen Unterordner des Servers. Typische Anwendung: eigene
Garry's-Mod-Addons, Minecraft-Plugins oder FiveM-Ressourcen, die im Repository gepflegt werden.

Zwischen zwei Starts ändert sich nichts. Ein Push auf GitHub wird also erst mit dem nächsten Neustart des
Servers übernommen, z. B. über einen Zeitplan mit der Power-Aktion „Neu starten“.

## Einrichten

1. Server öffnen → Tab **GitHub** → **Repository verbinden**.
2. **Repository:** `owner/name` oder die Adresse aus dem Browser
   (`https://github.com/owner/name`, auch mit `/tree/<branch>`).
3. **Branch oder Tag:** leer lassen für den Standard-Branch.
4. **Ordner im Repository:** leer lassen, um das ganze Repository zu übernehmen. Sonst z. B.
   `/gmod-server-files`: Dann wird nur der _Inhalt_ dieses Ordners kopiert, alles andere im Repository
   (README, andere Ordner) bleibt draußen.
5. **Zielordner:** z. B. `/garrysmod/addons/mein-addon`. Die Wurzel des Servers ist nicht erlaubt.
6. **Zugangstoken:** nur für private Repositories (siehe unten).
7. **Ordner spiegelt das Repository:**
   - **An:** Der Ordner enthält danach genau das Repository. Dateien, die dort sonst liegen (auch
     Konfigurationen, die der Server selbst schreibt), werden beim Abgleich gelöscht.
   - **Aus (Standard):** Dateien aus dem Repository werden überschrieben bzw. neu angelegt, alles andere
     im Ordner bleibt. Im Repository gelöschte Dateien bleiben dann aber ebenfalls liegen.

Das Repository wird beim nächsten Start geholt. Die Spalte **Stand** zeigt danach den Commit, den Zeitpunkt
und gegebenenfalls den Fehler.

### Beispiel: Garry's-Mod-Dateien in einem Unterordner

Das Repository `LostEvo/Gmod-Gamemode` enthält einen Ordner `gmod-server-files` mit `addons`,
`gamemodes` usw., die nach `garrysmod/` gehören:

| Feld                 | Wert                    |
| -------------------- | ----------------------- |
| Repository           | `LostEvo/Gmod-Gamemode` |
| Ordner im Repository | `/gmod-server-files`    |
| Zielordner           | `/garrysmod`            |
| Ordner spiegelt …    | **Aus**                 |

`gmod-server-files/addons/x/…` landet dann in `garrysmod/addons/x/…`. Spiegeln muss aus bleiben, weil
`garrysmod/` auch Dateien des Servers enthält (`cfg`, `data`, `cache`), die sonst gelöscht würden. Gibt es
den Ordner im Repository nicht (Tippfehler, anderer Branch), meldet der Tab einen Fehler und der Zielordner
bleibt unverändert.

## Private Repositories

Lege auf GitHub unter _Settings → Developer settings → Personal access tokens → Fine-grained tokens_ ein
Token an:

- **Repository access:** nur die Repositories, die der Server braucht
- **Permissions → Repository permissions → Contents:** _Read-only_ (mehr ist nicht nötig)
- Ablaufdatum nach Bedarf; ein abgelaufenes Token führt zu „Repository nicht gefunden oder kein Zugriff“

Das Token wird mit dem `APP_KEY` des Panels verschlüsselt gespeichert und nie wieder angezeigt. Beim
Bearbeiten bleibt ein leeres Feld das gespeicherte Token; „Token entfernen“ löscht es.

## Ablauf beim Start

1. Die Node fragt bei GitHub den aktuellen Commit des Branches bzw. Tags ab.
2. Ist er gleich dem zuletzt geholten und der Ordner vorhanden, passiert nichts weiter.
3. Sonst lädt sie das Archiv dieses Commits (höchstens 2 GiB) und entpackt es in den Ordner. Gesperrte
   Dateien des Eggs, Symlinks und unsichere Pfade werden übersprungen; das Speicherlimit gilt.
4. Die Konsole zeigt jeden Schritt mit `[GSP] GitHub …`. Während des Ladens erscheint alle 2 Sekunden ein
   Zwischenstand. Der Anteil kommt aus der ersten verfügbaren Quelle:
   - GitHub nennt die Archivgröße (selten): `12,4 MB von 30,0 MB (41 %), 213 Dateien …`
   - sonst die Dateiliste des Commits (eine zusätzliche Anfrage an die GitHub-API; bei „Ordner im
     Repository“ nur dessen Dateien): `18,2 MB von 41,5 MB entpackt (44 %), 213 von 512 Dateien …`
   - liefert GitHub die Liste nicht (sehr große Repositories, API-Limit), die Archivgröße vom letzten
     Abgleich als Schätzung, höchstens 99 %: `12,4 MB von ca. 30,0 MB (41 %), 213 Dateien …`
   - beim ersten Abgleich ohne diese Angaben nur `12,4 MB geladen, 213 Dateien …`

   Am Ende folgt `auf abc1234 aktualisiert (30,0 MB, 512 Dateien).` Gesperrte Dateien und solche, die
   `.gitattributes` vom Archiv ausnimmt, können den Anteil knapp unter 100 % enden lassen.

Schlägt ein Schritt fehl (GitHub nicht erreichbar, Token falsch, Branch gelöscht, Speicher voll), startet
der Server trotzdem mit dem bisherigen Stand. Die Ursache steht in der Konsole, im Tab GitHub und im
Aktivitätsprotokoll.

## Voraussetzungen

- Daemon mit API-Version 3 oder neuer, für „Ordner im Repository“ API-Version 5. Ist der Daemon älter, zeigt der Tab einen Hinweis und das Panel
  nimmt keine neuen Repositories (bzw. keinen Ordner im Repository) an. Aktualisieren: siehe [`BETRIEB.md`](BETRIEB.md).
- Die Node muss `github.com` und `api.github.com` per HTTPS erreichen.

## Rechte für Sub-User

| Recht           | Erlaubt                                               |
| --------------- | ----------------------------------------------------- |
| `github.read`   | Tab und Stand ansehen                                 |
| `github.create` | Repositories verbinden                                |
| `github.update` | Repository, Branch, Ordner, Token und Spiegeln ändern |
| `github.delete` | Repositories trennen (die Dateien bleiben)            |
