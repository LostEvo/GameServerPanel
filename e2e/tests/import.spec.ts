import { expect, test } from "@playwright/test";
import { PELICAN_FIXTURE_KEY, startFakePelican, type FakePelican } from "./fake-pelican";
import { adminPage, createMember, login, unique } from "./helpers";

/** bcrypt-Hash (Kosten 10) von PELICAN_PASSWORD, wie ihn Pelican in users.password speichert */
const PELICAN_PASSWORD = "Pelican-Passwort-1";
const PELICAN_HASH = "$2b$10$bcGqkCHUhGa1wHsYmdAqEeNYurHYUQd8fZqrGigcm6f3jZZDBEdKa";

let pelican: FakePelican;

test.beforeAll(async () => {
  pelican = await startFakePelican();
});

test.afterAll(async () => {
  await pelican.close();
});

test.describe("Import aus Pelican", () => {
  // Der zweite Test verwaltet die Sub-User eines Servers, den der erste übernommen hat.
  test.describe.configure({ mode: "serial" });

  test("liest Pelican aus, übernimmt Server und Passwörter", async ({ browser, page: member }) => {
    const { page, close } = await adminPage(browser);
    try {
      // Ziel-Node: ein Daemon läuft dort nicht, die Dateien bleiben also in Pelican
      const location = unique("imp-");
      await page.goto("/admin/locations");
      await page.getByRole("button", { name: "Standort anlegen" }).first().click();
      const locationDialog = page.getByRole("dialog");
      await locationDialog.locator("#short").fill(location);
      await locationDialog.getByRole("button", { name: "Anlegen" }).click();
      await expect(page.getByText("Standort angelegt.")).toBeVisible();

      const nodeName = unique("pelican-");
      await page.goto("/admin/nodes/new");
      await page.fill("#name", nodeName);
      await page.getByRole("combobox", { name: "Standort" }).click();
      await page.getByRole("option", { name: location }).click();
      await page.fill("#fqdn", "127.0.0.1");
      await page.fill("#daemonPort", "9");
      await page.fill("#memory", "65536");
      await page.fill("#disk", "512000");
      await page.getByRole("button", { name: "Node anlegen" }).click();
      await page.waitForURL(/\/admin\/nodes\/[^/]+\/configuration/);

      // Falscher Schlüssel
      await page.goto("/admin/import");
      await page.fill("#url", pelican.url);
      await page.fill("#apiKey", "papp_falscherSchluessel0123456789abcdefghijklmn");
      await page.getByRole("button", { name: "Panel auslesen" }).click();
      await expect(page.getByText("Das Panel hat den API-Schlüssel abgelehnt.")).toBeVisible();

      // Richtiger Schlüssel, ein gültiger und ein ungültiger Hash
      await page.fill("#apiKey", PELICAN_FIXTURE_KEY);
      await page.fill(
        "#passwordHashes",
        `max@player.example\t${PELICAN_HASH}\nkaputt@example.com\tkein-hash`,
      );
      await page.getByRole("button", { name: "Panel auslesen" }).click();
      await page.waitForURL(/\/admin\/import\/[^/]+$/);
      await expect(page.getByText("1 Zeile ungültig")).toBeVisible();
      await expect(page.getByText("Server zuerst in Pelican stoppen")).toBeVisible();

      // Node zuordnen, den Server mit dem kaputten Egg abwählen
      await page.getByRole("combobox", { name: "Node hier für Node 1" }).click();
      await page.getByRole("option", { name: `${nodeName} (127.0.0.1)` }).click();
      await page.getByRole("checkbox", { name: "Testserver übernehmen" }).click();
      await expect(page.getByText("2 Server können übernommen werden.")).toBeVisible();
      // Beim ersten Lauf wird Max mit dem Hash angelegt, bei wiederholten Läufen gibt es ihn schon
      await expect(page.getByRole("row", { name: /max@player\.example.*(argon2id|Bleibt)/ })).toBeVisible();

      await page.getByRole("button", { name: "Übernehmen", exact: true }).click();
      await page.getByRole("alertdialog").getByRole("button", { name: "Übernehmen" }).click();
      await expect(page.getByText(/2 Server angelegt\./)).toBeVisible();

      // Übersicht: die Node ist nicht erreichbar, der Lauf lässt sich noch nicht abschließen
      await expect(page.getByRole("link", { name: "GMod DarkRP" })).toBeVisible();
      await expect(page.getByText(pelican.uuids.valheim)).toBeVisible();
      await expect(page.getByText(pelican.uuids.broken)).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Import abschließen" })).toBeDisabled();

      await page.goto("/admin/activity?group=admin");
      await expect(page.getByText("Import übernommen (2 Server)").first()).toBeVisible();
    } finally {
      await close();
    }

    // Sub-User aus Pelican: meldet sich mit seinem Pelican-Passwort an (Sprache "en" aus Pelican) und sieht
    // den Server gesperrt, bis die Dateien übernommen wurden
    await login(member, "max@player.example", PELICAN_PASSWORD);
    const shortId = pelican.uuids.gmod.slice(0, 8);
    await member.goto(`/servers/${shortId}`);
    await expect(
      member.getByText("This server is being imported from the old panel.", { exact: false }),
    ).toBeVisible();
    await expect(member.getByText("The console becomes available once", { exact: false })).toBeVisible();
    await member.goto(`/servers/${shortId}/files`);
    await expect(member.getByText("Files become available once", { exact: false })).toBeVisible();
  });

  test("Backups-Tab: Anlegen ist gesperrt, solange der Server übernommen wird", async ({ browser }) => {
    const shortId = pelican.uuids.gmod.slice(0, 8);
    const { page, close } = await adminPage(browser);
    try {
      await page.goto(`/servers/${shortId}/backups`);
      // Limit aus Pelican (feature_limits.backups)
      await expect(page.getByText("0 von 5 Backups belegt.", { exact: false })).toBeVisible();
      await expect(page.getByText("Noch keine Backups")).toBeVisible();
      await page.getByRole("button", { name: "Backup erstellen" }).click();
      const dialog = page.getByRole("dialog");
      await dialog.locator("#name").fill("Vor dem Umzug");
      await dialog.locator("#ignore").fill("*.log\ncache/");
      await dialog.getByRole("button", { name: "Backup starten" }).click();
      await expect(dialog.getByText("Der Server wird gerade aus dem alten Panel übernommen.")).toBeVisible();
    } finally {
      await close();
    }
  });

  test("Transfer-Tab: gesperrt, solange der Server übernommen wird", async ({ browser }) => {
    const { page, close } = await adminPage(browser);
    try {
      await page.goto(`/admin/servers?q=${pelican.uuids.gmod}`);
      await page.locator(`a[href^="/admin/servers/"]`).filter({ hasText: "GMod DarkRP" }).first().click();
      await page.waitForURL(/\/admin\/servers\/[^/]+$/);
      await page.getByRole("link", { name: "Transfer" }).click();
      await page.waitForURL(/\/transfer$/);
      await expect(
        page.getByText("Der Server lässt sich gerade nicht übertragen (Installation, Import", {
          exact: false,
        }),
      ).toBeVisible();
      await expect(page.getByRole("button", { name: "Transfer starten" })).toHaveCount(0);
      await expect(page.getByText("Bisherige Transfers")).toHaveCount(0);
    } finally {
      await close();
    }
  });

  test("Zeitpläne: anlegen, Aufgaben ordnen, auslösen und löschen", async ({ browser }) => {
    const shortId = pelican.uuids.gmod.slice(0, 8);
    const { page, close } = await adminPage(browser);
    try {
      await page.goto(`/servers/${shortId}/schedules`);
      await expect(page.getByText("Noch keine Zeitpläne")).toBeVisible();
      await page.getByRole("link", { name: "Neuer Zeitplan" }).click();
      await page.fill("#name", "Nachtneustart");

      // Kein künftiger Termin: Vorschau und Server lehnen ab
      await page.fill("#minute", "61");
      await expect(
        page.getByText("Der Ausdruck ist ungültig oder hat keinen künftigen Termin."),
      ).toBeVisible();
      await page.getByRole("button", { name: "Zeitplan anlegen" }).click();
      await expect(page.getByText("Der Ausdruck hat keinen künftigen Termin.")).toBeVisible();

      await page.getByRole("button", { name: "Montags 04:00" }).click();
      const preview = page.getByRole("list", { name: "Nächste Termine" });
      await expect(preview.getByRole("listitem")).toHaveCount(5);
      await expect(preview.getByRole("listitem").first()).toContainText("Mo.");
      await expect(preview.getByRole("listitem").first()).toContainText("04:00");
      await page.getByRole("switch", { name: "Nur wenn der Server läuft" }).click();
      await page.getByRole("button", { name: "Zeitplan anlegen" }).click();
      await page.waitForURL(new RegExp(`/servers/${shortId}/schedules/[^/]+$`));
      await expect(page.getByText("0 4 * * 1")).toBeVisible();
      await expect(page.getByText("Noch nie gelaufen")).toBeVisible();
      await expect(page.getByRole("button", { name: "Jetzt ausführen" })).toBeDisabled();

      // Befehl und Neustart hinzufügen
      await page.getByRole("button", { name: "Aufgabe hinzufügen" }).click();
      let dialog = page.getByRole("dialog");
      await dialog.locator("#command").fill("say Neustart in 5 Minuten");
      await dialog.getByRole("button", { name: "Aufgabe hinzufügen" }).click();
      await expect(page.getByText("Aufgabe hinzugefügt.")).toBeVisible();

      await page.getByRole("button", { name: "Aufgabe hinzufügen" }).click();
      dialog = page.getByRole("dialog");
      await dialog.getByRole("combobox", { name: "Art" }).click();
      await page.getByRole("option", { name: "Power-Aktion" }).click();
      await dialog.getByRole("combobox", { name: "Aktion" }).click();
      await page.getByRole("option", { name: "Neu starten" }).click();
      await dialog.locator("#timeOffset").fill("300");
      await dialog.getByRole("button", { name: "Aufgabe hinzufügen" }).click();
      await expect(dialog).toHaveCount(0);

      const rows = page.getByRole("row");
      await expect(rows.nth(1)).toContainText("say Neustart in 5 Minuten");
      await expect(rows.nth(2)).toContainText("Neu starten");
      await expect(rows.nth(2)).toContainText("300 s");

      // Reihenfolge tauschen und den Befehl ändern
      await rows.nth(2).getByRole("button", { name: "Nach oben" }).click();
      await expect(rows.nth(1)).toContainText("Neu starten");
      await rows.nth(2).getByRole("button", { name: "Bearbeiten" }).click();
      dialog = page.getByRole("dialog");
      await expect(dialog.locator("#command")).toHaveValue("say Neustart in 5 Minuten");
      await dialog.locator("#command").fill("say Gleich geht es weiter");
      await dialog.getByRole("switch", { name: "Bei Fehler weitermachen" }).click();
      await dialog.getByRole("button", { name: "Speichern" }).click();
      await expect(page.getByText("Aufgabe gespeichert.")).toBeVisible();
      await expect(rows.nth(2)).toContainText("say Gleich geht es weiter");
      await expect(rows.nth(2)).toContainText("Weiter bei Fehler");

      // Jetzt ausführen: der Worker übernimmt (im Test läuft keiner, der Zeitplan bleibt angefordert)
      await page.getByRole("button", { name: "Jetzt ausführen" }).click();
      await expect(page.getByText("Der Zeitplan startet in wenigen Sekunden.")).toBeVisible();
      await expect(
        page.getByText("Startet gleich", { exact: true }).or(page.getByText("Läuft", { exact: true })),
      ).toBeVisible();
      await expect(page.getByRole("button", { name: "Jetzt ausführen" })).toBeDisabled();

      await page.goto(`/servers/${shortId}/schedules`);
      const row = page.getByRole("row", { name: /Nachtneustart/ });
      await expect(row).toContainText("2 Aufgaben");
      await expect(row).toContainText("Nur online");
      await expect(row).toContainText("0 4 * * 1");

      await row.getByRole("link", { name: "Nachtneustart" }).click();
      await page.getByRole("button", { name: "Löschen", exact: true }).first().click();
      await page.getByRole("alertdialog").getByRole("button", { name: "Löschen" }).click();
      await page.waitForURL(new RegExp(`/servers/${shortId}/schedules$`));
      await expect(page.getByText("Noch keine Zeitpläne")).toBeVisible();

      await page.goto(`/servers/${shortId}/activity?group=schedules`);
      await expect(page.getByText("Zeitplan Nachtneustart gelöscht")).toBeVisible();
      await expect(page.getByText("Zeitplan Nachtneustart manuell gestartet")).toBeVisible();
    } finally {
      await close();
    }
  });

  test("Datenbanken: Host anlegen, Datenbank anlegen, Passwort ändern und löschen", async ({ browser }) => {
    // Zugang mit globalen Rechten, z. B. mysql://root:root@127.0.0.1:3306 (CI)
    const hostUrl = process.env.E2E_DATABASE_HOST_URL;
    test.skip(!hostUrl, "E2E_DATABASE_HOST_URL fehlt");
    const host = new URL(hostUrl ?? "mysql://x@127.0.0.1");
    const shortId = pelican.uuids.gmod.slice(0, 8);
    const { page, close } = await adminPage(browser);
    try {
      const hostName = unique("mariadb-");
      await page.goto("/admin/database-hosts/new");
      await page.fill("#name", hostName);
      await page.fill("#host", host.hostname);
      await page.fill("#port", host.port || "3306");
      await page.fill("#username", decodeURIComponent(host.username));
      await page.fill("#password", "falsches-passwort");
      await page.getByRole("button", { name: "Host anlegen" }).click();
      await expect(page.getByText("Benutzer oder Passwort falsch.", { exact: false })).toBeVisible();
      await page.fill("#password", decodeURIComponent(host.password));
      await page.getByRole("button", { name: "Host anlegen" }).click();
      await page.waitForURL(/\/admin\/database-hosts\/[^/]+\?created=1$/);
      await expect(page.getByText("Datenbank-Host angelegt.")).toBeVisible();
      const hostPage = page.url().replace(/\?.*$/, "");

      await page.goto(`/servers/${shortId}/databases`);
      // Limit aus Pelican (feature_limits.databases)
      await expect(page.getByText("0 von 2 Datenbanken belegt.")).toBeVisible();
      const suffix = unique("rp").replace(/-/g, "_");
      await page.getByRole("button", { name: "Neue Datenbank" }).click();
      let dialog = page.getByRole("dialog");
      await expect(dialog.getByText(`s${shortId}_`, { exact: true })).toBeVisible();
      await dialog.locator("#name").fill(suffix);
      await dialog.getByRole("button", { name: "Datenbank anlegen" }).click();
      await expect(page.getByText("Datenbank angelegt.").first()).toBeVisible();
      const name = `s${shortId}_${suffix}`;
      const row = page.getByRole("row", { name: new RegExp(name) });
      await expect(row).toContainText(`${host.hostname}:${host.port || "3306"}`);
      await expect(row).toContainText("%");

      // Gleicher Name ein zweites Mal
      await page.getByRole("button", { name: "Neue Datenbank" }).click();
      dialog = page.getByRole("dialog");
      await dialog.locator("#name").fill(suffix);
      await dialog.getByRole("button", { name: "Datenbank anlegen" }).click();
      await expect(dialog.getByText("Eine Datenbank mit diesem Namen gibt es schon.")).toBeVisible();
      await page.keyboard.press("Escape");

      // Zugangsdaten anzeigen, Passwort neu setzen: danach ein anderes
      await row.getByRole("button", { name: "Zugangsdaten anzeigen" }).click();
      dialog = page.getByRole("dialog");
      const first = await dialog.getByRole("textbox", { name: "Passwort" }).inputValue();
      expect(first).toMatch(/^[A-Za-z0-9]{32}$/);
      await expect(dialog.getByRole("textbox", { name: "Verbindungs-URL" })).toHaveValue(
        new RegExp(`^mysql://u${shortId}_[0-9a-f]+:${first}@.+/${name}$`),
      );
      await page.keyboard.press("Escape");
      await row.getByRole("button", { name: "Passwort neu setzen" }).click();
      await page.getByRole("alertdialog").getByRole("button", { name: "Passwort neu setzen" }).click();
      await expect(page.getByText("Neues Passwort gesetzt.", { exact: false }).first()).toBeVisible();
      await row.getByRole("button", { name: "Zugangsdaten anzeigen" }).click();
      dialog = page.getByRole("dialog");
      await expect(dialog.getByRole("textbox", { name: "Passwort" })).not.toHaveValue(first);
      await page.keyboard.press("Escape");

      // Solange eine Datenbank darauf liegt, lässt sich der Host nicht löschen
      await page.goto(hostPage);
      await expect(page.getByText("Auf diesem Host liegt 1 Datenbank", { exact: false })).toBeVisible();
      await expect(page.getByRole("button", { name: "Löschen" })).toHaveCount(0);

      await page.goto(`/servers/${shortId}/databases`);
      await page
        .getByRole("row", { name: new RegExp(name) })
        .getByRole("button", { name: "Löschen" })
        .click();
      await page.getByRole("alertdialog").getByRole("button", { name: "Löschen" }).click();
      await expect(page.getByText("Datenbank gelöscht.").first()).toBeVisible();
      await expect(page.getByText("Noch keine Datenbanken")).toBeVisible();

      await page.goto(hostPage);
      await page.getByRole("button", { name: "Löschen" }).click();
      await page.getByRole("alertdialog").getByRole("button", { name: "Löschen" }).click();
      await page.waitForURL(/\/admin\/database-hosts$/);
      await expect(page.getByText(hostName)).toHaveCount(0);

      await page.goto(`/servers/${shortId}/activity?group=databases`);
      await expect(page.getByText(`Datenbank ${name} angelegt`)).toBeVisible();
      await expect(page.getByText(`Passwort der Datenbank ${name} neu gesetzt`)).toBeVisible();
      await expect(page.getByText(`Datenbank ${name} gelöscht`)).toBeVisible();
    } finally {
      await close();
    }
  });

  test("Benachrichtigungen: Discord-Webhook für den Server anlegen und löschen", async ({ browser }) => {
    const shortId = pelican.uuids.gmod.slice(0, 8);
    const { page, close } = await adminPage(browser);
    try {
      const name = unique("srv-discord-");
      await page.goto(`/servers/${shortId}`);
      await page.getByRole("main").getByRole("link", { name: "Benachrichtigungen" }).click();
      await page.waitForURL(new RegExp(`/servers/${shortId}/notifications$`));
      await expect(page.getByText("0 von 5 Discord-Webhooks.", { exact: false })).toBeVisible();
      await page.getByRole("link", { name: "Webhook hinzufügen" }).first().click();
      // Node-Ereignisse gibt es pro Server nicht
      await expect(page.getByRole("checkbox", { name: "Server abgestürzt" })).toBeChecked();
      await expect(page.getByRole("checkbox", { name: "Node nicht erreichbar" })).toHaveCount(0);
      await page.fill("#name", name);
      await page.fill(
        "#webhookUrl",
        "https://discord.com/api/webhooks/223344556677889900/srv-token_abcdefghijklmnopqrstuvwxyz",
      );
      await page.getByRole("button", { name: "Anlegen" }).click();
      await page.waitForURL(new RegExp(`/servers/${shortId}/notifications/[^/]+\\?created=1$`));
      await expect(
        page.getByText("discord.com/api/webhooks/223344556677889900/••••••").first(),
      ).toBeVisible();

      await page.goto(`/servers/${shortId}/notifications`);
      await expect(page.getByText("1 von 5 Discord-Webhooks.", { exact: false })).toBeVisible();
      const row = page.getByRole("row", { name: new RegExp(name) });
      await expect(row).toContainText("5 Ereignisse");
      await row.getByRole("link").click();
      await page.getByRole("button", { name: "Löschen" }).click();
      await page.getByRole("alertdialog").getByRole("button", { name: "Löschen" }).click();
      await page.waitForURL(new RegExp(`/servers/${shortId}/notifications$`));
      await expect(page.getByText("Noch keine Benachrichtigungen")).toBeVisible();

      await page.goto(`/servers/${shortId}/activity?group=manage`);
      await expect(page.getByText(`Benachrichtigung ${name} angelegt`)).toBeVisible();
      await expect(page.getByText(`Benachrichtigung ${name} gelöscht`)).toBeVisible();
    } finally {
      await close();
    }
  });

  test("GitHub: Repository verbinden, bearbeiten und trennen", async ({ browser }) => {
    const shortId = pelican.uuids.gmod.slice(0, 8);
    const { page, close } = await adminPage(browser);
    try {
      await page.goto(`/servers/${shortId}`);
      await page.getByRole("main").getByRole("link", { name: "GitHub" }).click();
      await page.waitForURL(new RegExp(`/servers/${shortId}/github$`));
      await expect(page.getByText("0 von 10 Repositories.", { exact: false })).toBeVisible();
      await expect(page.getByText("Kein Repository verbunden")).toBeVisible();

      // Ungültige Eingaben werden am Feld gemeldet
      await page.getByRole("button", { name: "Repository verbinden" }).click();
      let dialog = page.getByRole("dialog");
      await dialog.locator("#repository").fill("https://gitlab.com/lostevo/addon");
      await dialog.locator("#path").fill("/");
      await dialog.getByRole("button", { name: "Verbinden" }).click();
      await expect(dialog.getByText("GitHub-Repository als owner/name", { exact: false })).toBeVisible();

      // Adresse mit Branch, privates Repository mit Token
      await dialog.locator("#repository").fill("https://github.com/lostevo/e2e-addon/tree/release");
      await dialog.locator("#path").fill("/garrysmod/addons/e2e-addon/");
      await dialog.locator("#token").fill("github_pat_e2e_0123456789");
      await dialog.getByRole("button", { name: "Verbinden" }).click();
      await expect(page.getByText("Repository verbunden.", { exact: false }).first()).toBeVisible();
      const row = page.getByRole("row", { name: /lostevo\/e2e-addon/ });
      await expect(row).toContainText("release");
      await expect(row).toContainText("/garrysmod/addons/e2e-addon");
      await expect(row).toContainText("Privat");
      await expect(row).toContainText("Beim nächsten Start");

      // Bearbeiten: Token bleibt, Spiegeln an
      await row.getByRole("button", { name: "Bearbeiten" }).click();
      dialog = page.getByRole("dialog");
      await expect(dialog.getByText("Ein Token ist gespeichert.", { exact: false })).toBeVisible();
      await dialog.locator("#branch").fill("");
      await dialog.locator("#source").fill("/gmod-server-files/");
      await dialog.getByRole("switch", { name: "Ordner spiegelt das Repository" }).click();
      await dialog.getByRole("button", { name: "Speichern" }).click();
      await expect(page.getByText("Repository gespeichert.", { exact: false }).first()).toBeVisible();
      await expect(row).toContainText("aus /gmod-server-files");
      await expect(row).toContainText("Standard-Branch");
      await expect(row).toContainText("Spiegeln");
      await expect(row).toContainText("Privat");

      await row.getByRole("button", { name: "Trennen" }).click();
      await page.getByRole("alertdialog").getByRole("button", { name: "Trennen" }).click();
      await expect(page.getByText("Repository getrennt.").first()).toBeVisible();
      await expect(page.getByText("Kein Repository verbunden")).toBeVisible();

      await page.goto(`/servers/${shortId}/activity?group=manage`);
      await expect(
        page.getByText("GitHub-Repository lostevo/e2e-addon mit /garrysmod/addons/e2e-addon verbunden"),
      ).toBeVisible();
      await expect(
        page.getByText("GitHub-Repository lostevo/e2e-addon (/garrysmod/addons/e2e-addon) getrennt"),
      ).toBeVisible();
    } finally {
      await close();
    }
  });

  test("Sub-User hinzufügen, Rechte ändern und Server verlassen", async ({ browser }) => {
    const shortId = pelican.uuids.gmod.slice(0, 8);
    const { page, close } = await adminPage(browser);
    const memberContext = await browser.newContext();
    const member = await memberContext.newPage();
    try {
      const username = unique("sub");
      await createMember(page, member, username, "Sub-User-Passwort-1");

      await page.goto(`/servers/${shortId}/users`);
      // Aus Pelican übernommener Sub-User
      await expect(page.getByRole("link", { name: "spieler_max" })).toBeVisible();
      await page.getByRole("link", { name: "Nutzer hinzufügen" }).click();
      await page.fill("#email", "niemand@example.com");
      await page.getByRole("checkbox", { name: "Alle Rechte für Steuerung" }).click();
      await page.getByRole("button", { name: "Nutzer hinzufügen" }).click();
      await expect(page.getByText("Es gibt kein Konto mit dieser E-Mail-Adresse.")).toBeVisible();

      await page.fill("#email", `${username}@example.com`);
      await page.getByRole("checkbox", { name: "Dateien lesen und herunterladen" }).click();
      // Leserecht wird beim Anhaken ergänzt
      await expect(page.getByRole("checkbox", { name: "Verzeichnisse auflisten" })).toBeChecked();
      await page.getByRole("button", { name: "Nutzer hinzufügen" }).click();
      await page.waitForURL(new RegExp(`/servers/${shortId}/users$`));
      await page.getByRole("link", { name: username }).click();
      await expect(page.getByRole("checkbox", { name: "Hart beenden (Kill)" })).toBeChecked();
      await page.getByRole("checkbox", { name: "Hart beenden (Kill)" }).click();
      await page.getByRole("button", { name: "Speichern" }).click();
      await expect(page.getByText("Rechte gespeichert.", { exact: false })).toBeVisible();

      await page.goto(`/servers/${shortId}/activity?group=users`);
      await expect(page.getByText(`Rechte von ${username}@example.com geändert`)).toBeVisible();
      await expect(page.getByText(`Sub-User ${username}@example.com hinzugefügt`)).toBeVisible();

      // Der Sub-User sieht den Server, aber nur seine Tabs und nur sich selbst unter „Nutzer“
      await member.goto("/servers");
      await expect(member.getByRole("link", { name: "GMod DarkRP" }).first()).toBeVisible();
      await member.goto(`/servers/${shortId}/users`);
      await expect(member.getByText("Du hast über einen Sub-User-Zugang Zugriff")).toBeVisible();
      await expect(member.getByRole("link", { name: "Dateien" })).toBeVisible();
      await expect(member.getByRole("link", { name: "Verwaltung" })).toHaveCount(0);
      await expect(member.getByRole("link", { name: "spieler_max" })).toHaveCount(0);
      await member.getByRole("link", { name: username }).click();
      await member.getByRole("button", { name: "Server verlassen" }).click();
      await member.getByRole("alertdialog").getByRole("button", { name: "Server verlassen" }).click();
      await member.waitForURL(/\/servers$/);
      await member.goto(`/servers/${shortId}`);
      await expect(member.getByText("Seite nicht gefunden")).toBeVisible();
    } finally {
      await memberContext.close();
      await close();
    }
  });
});

test.describe("Import aus Pterodactyl", () => {
  test("erkennt Pterodactyl, baut die Eggs aus den Nests und verwirft die Vorschau", async ({ browser }) => {
    const pterodactyl = await startFakePelican("pterodactyl");
    const { page, close } = await adminPage(browser);
    try {
      await page.goto("/admin/import");
      await page.fill("#url", pterodactyl.url);
      await page.fill("#apiKey", PELICAN_FIXTURE_KEY);
      await page.getByRole("button", { name: "Panel auslesen" }).click();
      await page.waitForURL(/\/admin\/import\/[^/]+$/);
      const runUrl = page.url();
      await expect(page.getByText("Server zuerst in Pterodactyl stoppen")).toBeVisible();
      await expect(page.getByText("Eggs in Pterodactyl")).toBeVisible();
      // Bei Pelican scheitert der Export dieses Eggs; aus Pterodactyl entsteht es aus den Attributen
      await expect(page.getByText("Egg-Export aus Pterodactyl fehlgeschlagen", { exact: false })).toHaveCount(
        0,
      );

      await page.getByRole("button", { name: "Verwerfen" }).click();
      await page.getByRole("alertdialog").getByRole("button", { name: "Verwerfen" }).click();
      await page.waitForURL(/\/admin\/import$/);
      await page.goto(runUrl);
      await expect(page.getByText("Seite nicht gefunden")).toBeVisible();
    } finally {
      await close();
      await pterodactyl.close();
    }
  });
});
