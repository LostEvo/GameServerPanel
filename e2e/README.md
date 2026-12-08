# Browser-Tests (Playwright)

Die Tests prüfen das gebaute Panel im echten Browser: Anmeldung und Fehlversuche,
Sicherheits-Header und CSP-Nonces, SSH-Schlüssel, Zwei-Faktor-Anmeldung mit Wiederherstellungscode,
Rechte von Mitgliedern, das Aktivitätsprotokoll und den Pelican-Import. Daemon und Worker werden dafür
nicht gebraucht; den Import testet ein simuliertes Pelican (`tests/fake-pelican.ts`) auf einem freien
lokalen Port.

## Voraussetzungen

- MariaDB und Redis laufen, `DATABASE_URL`, `REDIS_URL`, `APP_KEY`, `AUTH_SECRET` und `APP_URL` sind gesetzt.
- Eine **leere** Datenbank mit Migrationen und Seed. Der Seed legt den Test-Admin an:

  ```bash
  pnpm db:deploy
  ```

  ```bash
  SEED_ADMIN_EMAIL=e2e-admin@example.com SEED_ADMIN_USERNAME=e2e-admin SEED_ADMIN_PASSWORD=E2E-Admin-Passwort-1 pnpm db:seed
  ```

- Das Panel ist gebaut (`pnpm build`) und Chromium für Playwright installiert:

  ```bash
  pnpm --filter @gsp/e2e exec playwright install --with-deps chromium
  ```

Andere Zugangsdaten für den Admin lassen sich mit `E2E_ADMIN_USERNAME` und `E2E_ADMIN_PASSWORD` setzen.

Der Test der Datenbanken braucht einen MariaDB-Zugang mit globalen Rechten (`GRANT OPTION`), z. B.
`E2E_DATABASE_HOST_URL=mysql://root:root@127.0.0.1:3306`; ohne die Variable wird er übersprungen. Die
Vitest-Tests des Panels nutzen dafür `TEST_DATABASE_HOST_URL`.

## Ausführen

```bash
pnpm e2e
```

Ohne `E2E_BASE_URL` startet Playwright das Panel selbst (`pnpm --filter @gsp/panel start`, Port 3000)
oder nutzt ein dort bereits laufendes. Gegen eine andere Instanz:

```bash
E2E_BASE_URL=http://localhost:3200 pnpm e2e
```

Die Tests laufen nacheinander (ein Worker), legen Datensätze mit eindeutigen Namen an und räumen nicht auf.
Der Admin meldet sich im Projekt `setup` einmal an. Die Sitzung liegt in `e2e/.auth/` (ignoriert von Git).

## Wiederholte Läufe

Das Panel begrenzt Anmeldeversuche: 8 pro Konto und 30 pro IP-Adresse im Zeitfenster.
Mehrere Läufe hintereinander stoßen deshalb an das Limit. Dann die Zähler in Redis löschen
(nur auf Test-Instanzen):

```bash
redis-cli --scan --pattern 'ratelimit:login:*' | xargs -r redis-cli del
```

In der CI läuft die Suite einmal gegen eine frische Datenbank. Bei Fehlern liegen
HTML-Bericht und Traces als Artefakt `playwright-report` am Workflow-Lauf.
