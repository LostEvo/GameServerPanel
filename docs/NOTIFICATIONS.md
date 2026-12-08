# Benachrichtigungen (Discord-Webhooks)

Das Panel schickt bei wichtigen Ereignissen eine Nachricht in einen Discord-Kanal: wenn ein Server
abstürzt, ein Backup scheitert oder eine Node ausfällt. Es gibt zwei Arten von Zielen:

- **Global** unter **Admin → Benachrichtigungen** (Recht `notifications.manage`, höchstens 25 Ziele).
  Globale Ziele bekommen die Ereignisse **aller** Server und als einzige die Node-Ereignisse.
- **Pro Server** im Tab **Benachrichtigungen** des Servers (höchstens 5 Ziele). Besitzer und Admins dürfen
  das immer, Sub-User brauchen die Rechte unter „Benachrichtigungen“ (ansehen, anlegen, ändern, löschen).

## Webhook in Discord anlegen

1. In Discord: **Servereinstellungen → Integrationen → Webhooks → Neuer Webhook**, Kanal wählen,
   **Webhook-URL kopieren**.
2. Im Panel ein Ziel anlegen, die Adresse einfügen und die gewünschten Ereignisse ankreuzen.
3. **Testnachricht** drücken. Kommt sie an, ist alles eingerichtet; sonst steht die Antwort von Discord
   direkt auf der Seite.

Angenommen werden nur Adressen von `discord.com` (auch `discordapp.com`, `ptb.` und `canary.`), optional
mit `?thread_id=…` für einen Thread in einem Forum-Kanal. Das Panel speichert die Adresse mit `APP_KEY`
verschlüsselt und zeigt sie danach nur noch gekürzt an (`discord.com/api/webhooks/<id>/••••••`). Beim
Bearbeiten bleibt das Feld leer; leer lassen behält die gespeicherte Adresse.

Die Sprache der Nachrichten (Deutsch oder Englisch) wird pro Ziel eingestellt, unabhängig von der Sprache
im Panel.

## Ereignisse

| Ereignis                         | Wann                                                                                                     | Vorauswahl |
| -------------------------------- | -------------------------------------------------------------------------------------------------------- | ---------- |
| Server abgestürzt                | Der Prozess hat sich unerwartet beendet; mit Exit-Code, OOM-Kill und ob bzw. wann der Daemon neu startet | ja         |
| Installation fehlgeschlagen      | Das Install-Skript ist bei Installation oder Neuinstallation gescheitert                                 | ja         |
| Backup erstellt                  | Jedes erfolgreich abgeschlossene Backup, mit Namen                                                       | nein       |
| Backup fehlgeschlagen            | Ein Backup ist gescheitert oder wurde abgebrochen                                                        | ja         |
| Wiederherstellung fehlgeschlagen | Ein Backup ließ sich nicht zurückspielen                                                                 | ja         |
| Transfer abgeschlossen           | Der Server ist auf eine andere Node umgezogen                                                            | nein       |
| Transfer fehlgeschlagen          | Ein Umzug ist gescheitert (nicht bei Abbruch durch einen Admin)                                          | ja         |
| Node nicht erreichbar            | Eine Node antwortet seit drei Minuten nicht (nur global)                                                 | ja         |
| Node wieder erreichbar           | Eine ausgefallene Node antwortet wieder, mit Dauer des Ausfalls (nur global)                             | ja         |

Nodes im Wartungsmodus lösen keine Node-Ereignisse aus, ebenso Nodes, die sich noch nie gemeldet haben.
Jede Nachricht ist ein Embed mit Servername und, wenn `APP_URL` gesetzt ist, einem Link zum Server im
Panel. Erwähnungen (`@everyone`, Rollen, Nutzer) werden nie ausgelöst; Namen werden für Markdown maskiert.

## Zustellung

Das Panel und der Worker schreiben jede Nachricht zuerst in einen Ausgang in der Datenbank
(`NotificationDelivery`). Der Worker stellt alle 5 Sekunden zu, pro Webhook der Reihe nach, sodass die
Reihenfolge erhalten bleibt und das Rate-Limit von Discord eingehalten wird.

- **Wiederholungen:** Bei Rate-Limit (429, die Wartezeit nennt Discord), Zeitüberschreitung oder
  Serverfehlern versucht es der Worker nach 30 s, 2 min, 10 min, 30 min und 60 min erneut, insgesamt
  höchstens sechsmal. Danach gilt die Nachricht als nicht zustellbar.
- **Gelöschter Webhook:** Antwortet Discord mit 401, 403 oder 404, schaltet das Panel das Ziel ab und
  verwirft dessen offene Nachrichten. Die Seite des Ziels zeigt den Grund; mit einer neuen Adresse und
  „Aktiv“ läuft es wieder.
- **Stau:** Pro Ziel werden höchstens 50 offene Nachrichten gehalten; was darüber hinaus anfällt, verfällt.
- Der letzte Fehler und der Zeitpunkt der letzten Nachricht stehen in der Liste der Ziele. Zugestellte und
  gescheiterte Einträge löscht der Worker nach 14 Tagen.

## Betrieb

- Der **Worker** verschickt die Nachrichten und erkennt ausgefallene Nodes; ohne Worker bleiben sie im
  Ausgang liegen und gehen raus, sobald er wieder läuft.
- Der Worker braucht `APP_URL` für die Links in den Nachrichten (im Deployment-Paket ist es gesetzt). Fehlt
  es, kommen die Nachrichten ohne Link.
- Ausgehende Verbindungen zu `discord.com` (Port 443) müssen vom Panel (Testnachricht) und vom Worker aus
  erlaubt sein.
- Abstürze meldet der Daemon an `POST {panel_url}/api/remote/servers/{uuid}/crash`; dafür ist nichts
  einzurichten.

Anlegen, Ändern, Löschen und Testnachrichten stehen im Aktivitätsprotokoll (Filter „Verwaltung“ beim
Server, „Administration“ bei globalen Zielen). Abstürze stehen beim Server unter „Steuerung“.
