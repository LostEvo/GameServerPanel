# Discord-Login einrichten

Das Panel nutzt Discord nur zur Anmeldung (OAuth2, Scopes `identify` und `email`). Es liest keine Server,
Nachrichten oder Freunde aus und speichert keine Discord-Tokens.

Ohne Discord-Konfiguration funktioniert das Panel normal mit E-Mail und Passwort; der Discord-Knopf bleibt
dann einfach verborgen.

## 1. Anwendung im Developer Portal anlegen

1. <https://discord.com/developers/applications> öffnen und mit dem Discord-Konto anmelden, dem die App gehören soll.
2. **New Application** → Name eingeben (z. B. „LostEvo Panel“) → den Nutzungsbedingungen zustimmen → **Create**.
3. Optional unter **General Information**: App-Icon und Beschreibung setzen. Beides sehen Nutzer im Zustimmungsdialog.

Einen Bot brauchst du nicht. Unter **Installation** kannst du die Install-Links auf „None“ stellen.

## 2. Redirect-URL eintragen

**OAuth2** → **Redirects** → **Add Redirect** und genau diese Adresse eintragen (ohne Schrägstrich am Ende):

| Umgebung                          | Redirect-URL                                         |
| --------------------------------- | ---------------------------------------------------- |
| Lokale Entwicklung                | `http://localhost:3000/api/auth/callback/discord`    |
| Neues Panel während der Migration | `https://gsp.lostevo.de/api/auth/callback/discord`   |
| Nach dem Umzug                    | `https://panel.lostevo.de/api/auth/callback/discord` |

Allgemein gilt: `{APP_URL}/api/auth/callback/discord`. Mehrere Redirects dürfen gleichzeitig eingetragen sein,
z. B. die Migrations- und die spätere Adresse. Danach **Save Changes**.

Die Adresse steht auch unter **Admin → Einstellungen → Anmeldung und Registrierung** zum Kopieren bereit,
solange Discord noch nicht eingerichtet ist.

## 3. Client-ID und Secret in die `.env`

Unter **OAuth2** → **Client information**:

- **Client ID** kopieren.
- **Client Secret** → **Reset Secret** → bestätigen → das angezeigte Secret sofort kopieren (es wird nur einmal gezeigt).

In der `.env` des Panels:

```dotenv
DISCORD_CLIENT_ID=123456789012345678
DISCORD_CLIENT_SECRET=hier-das-secret
```

`APP_URL` muss zur eingetragenen Redirect-URL passen (Schema, Domain, Port). Danach das Panel neu starten.

Das Secret gehört nur in die `.env` auf dem Server, nie ins Repository oder in Chats. Ist es doch einmal
öffentlich geworden: im Portal **Reset Secret**, neuen Wert eintragen, Panel neu starten.

## 4. Im Panel einschalten

**Admin → Einstellungen → Anmeldung und Registrierung → Anmeldung mit Discord**. Der Schalter ist standardmäßig an;
der Knopf erscheint, sobald Client-ID und Secret gesetzt sind.

## Wie sich der Login verhält

| Situation                                                              | Ergebnis                                                                                       |
| ---------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| Discord-Konto ist bereits mit einem Panel-Konto verknüpft              | Anmeldung (mit 2FA-Abfrage, falls aktiv)                                                       |
| Angemeldeter Nutzer klickt **Konto → Sicherheit → Discord verknüpfen** | Discord wird mit diesem Konto verknüpft                                                        |
| Unbekanntes Discord-Konto, Registrierung offen                         | Neues Konto; Benutzername aus dem Discord-Namen, E-Mail von Discord (muss dort bestätigt sein) |
| Unbekanntes Discord-Konto, Registrierung nur mit Einladung             | Nur über den Einladungslink (Knopf „Mit Discord registrieren“ auf der Registrierungsseite)     |
| Unbekanntes Discord-Konto, Registrierung geschlossen                   | Abgelehnt                                                                                      |
| E-Mail von Discord gehört schon einem Panel-Konto                      | Abgelehnt; erst normal anmelden und dann unter Sicherheit verknüpfen                           |

Aus Sicherheitsgründen wird ein Discord-Konto nie automatisch über die gleiche E-Mail-Adresse mit einem
bestehenden Konto verbunden. Sonst könnte jemand, der die Adresse bei Discord einträgt, ein fremdes Konto übernehmen.

Der allererste Nutzer (Root-Admin) muss sich per E-Mail und Passwort registrieren oder per `pnpm db:seed`
angelegt werden. Discord lässt sich danach verknüpfen.

Trennen ist unter **Konto → Sicherheit** möglich, sobald das Konto ein Passwort hat, damit man sich danach
noch anmelden kann.

## Fehlersuche

| Meldung                                                 | Ursache und Lösung                                                                          |
| ------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| Discord zeigt „Invalid OAuth2 redirect_uri“             | Redirect-URL im Portal stimmt nicht exakt mit `{APP_URL}/api/auth/callback/discord` überein |
| „Discord ist auf dem Server nicht richtig eingerichtet“ | Client-ID oder Secret falsch bzw. Secret zurückgesetzt; `.env` prüfen und neu starten       |
| „E-Mail-Adresse ist bei Discord nicht bestätigt“        | In Discord unter Einstellungen → Mein Account die E-Mail bestätigen                         |
| Knopf fehlt                                             | Client-ID/Secret fehlen in der `.env` oder der Schalter in den Einstellungen ist aus        |
