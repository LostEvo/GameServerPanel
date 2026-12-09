# Datenbanken für Gameserver

Viele Gameserver brauchen eine MySQL-Datenbank (z. B. DarkRP, LuckPerms, ESX). Das Panel legt sie auf
einem **Datenbank-Host** an: einem MariaDB- oder MySQL-Server, den du unter
_Admin → Datenbank-Hosts_ einträgst. Jede Datenbank bekommt einen eigenen Benutzer, der nur auf diese eine
Datenbank zugreifen darf.

## Host vorbereiten

Der Host kann die MariaDB des Panels sein oder ein eigener Server, z. B. auf einer Node. Die Gameserver
müssen ihn unter der Adresse erreichen, die du im Panel einträgst; das Panel ebenfalls.

1. Der Datenbankserver muss Verbindungen von außen annehmen. Bei MariaDB in
   `/etc/mysql/mariadb.conf.d/50-server.cnf`:

   ```ini
   [mysqld]
   bind-address = 0.0.0.0
   ```

   Danach `systemctl restart mariadb`. Gib Port 3306 in der Firewall nur für die Nodes und das Panel frei.

2. Einen Zugang für das Panel anlegen. Er braucht globale Rechte mit `GRANT OPTION`, weil er Datenbanken
   und Benutzer anlegt und ihnen Rechte gibt. `203.0.113.10` ist hier die Adresse des Panels:

   ```sql
   CREATE USER 'gsp_panel'@'203.0.113.10' IDENTIFIED BY 'ein-langes-zufaelliges-passwort';
   GRANT ALL PRIVILEGES ON *.* TO 'gsp_panel'@'203.0.113.10' WITH GRANT OPTION;
   ```

   Läuft das Panel in Docker auf demselben Server, verbindet es sich aus dem Docker-Netz; nimm dann
   dessen Bereich (z. B. `'172.%'`) oder die Adresse des Hosts im Docker-Netz.

3. Im Panel unter _Admin → Datenbank-Hosts → Neuer Host_ Adresse, Port, Benutzer und Passwort eintragen.
   Beim Speichern prüft das Panel Verbindung und Rechte; das Passwort wird mit `APP_KEY` verschlüsselt.

## Welcher Host wird genutzt?

- Ein Host mit **Node** dient bevorzugt den Servern dieser Node; ein Host ohne Node allen.
- Unter mehreren passenden Hosts nimmt das Panel den mit den wenigsten Datenbanken, der seine
  **Höchstzahl** noch nicht erreicht hat.
- Wie viele Datenbanken ein Server haben darf, steht in seinen Limits (_Admin → Server → Ressourcen_,
  „Datenbanken“). 0 heißt: keine.

## Was Nutzer sehen

Im Tab _Datenbanken_ eines Servers lassen sich Datenbanken anlegen (Name mit Präfix `s<kurz-id>_`),
Zugangsdaten mit Verbindungs-URL anzeigen, das Passwort neu setzen und Datenbanken löschen. Die Rechte
dafür sind `database.create`, `database.read`, `database.view-password`, `database.update` und
`database.delete`.

Das Passwort besteht aus 32 Buchstaben und Ziffern, damit es ohne Escaping in Konfigurationsdateien passt.
„Verbindungen von“ ist der Host-Teil des MySQL-Benutzers: `%` erlaubt alle Adressen, enger ist z. B. die
IP der Node.

## Löschen

- Eine Datenbank wird auf dem Host mit allen Tabellen und dem Benutzer gelöscht. Ist der Host nicht
  erreichbar, bleibt sie im Panel stehen, damit nichts unbemerkt übrig bleibt.
- Wird ein Server gelöscht, entfernt das Panel auch seine Datenbanken. Fehler dabei landen im Log des
  Panels; die Datenbank muss dann von Hand gelöscht werden.
- Einen Host kann man erst löschen, wenn keine Datenbank mehr darauf liegt. Auf dem Host selbst ändert das
  Löschen nichts.

## Aus Pelican übernommene Server

Der Import aus Pelican oder Pterodactyl übernimmt die Datenbanken nicht ins Panel; sie bleiben auf ihrem bisherigen Host und
funktionieren unverändert weiter, weil die Zugangsdaten in den Dateien des Servers stehen.
