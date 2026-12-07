import { expect, test } from "@playwright/test";
import { PELICAN_FIXTURE_KEY, startFakePelican, type FakePelican } from "./fake-pelican";
import { adminPage, login, unique } from "./helpers";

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
      await page.getByRole("button", { name: "Pelican auslesen" }).click();
      await expect(page.getByText("Pelican hat den API-Schlüssel abgelehnt.")).toBeVisible();

      // Richtiger Schlüssel, ein gültiger und ein ungültiger Hash
      await page.fill("#apiKey", PELICAN_FIXTURE_KEY);
      await page.fill(
        "#passwordHashes",
        `max@player.example\t${PELICAN_HASH}\nkaputt@example.com\tkein-hash`,
      );
      await page.getByRole("button", { name: "Pelican auslesen" }).click();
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
      await expect(page.getByText("Import aus Pelican übernommen (2 Server)").first()).toBeVisible();
    } finally {
      await close();
    }

    // Sub-User aus Pelican: meldet sich mit seinem Pelican-Passwort an (Sprache "en" aus Pelican) und sieht
    // den Server gesperrt, bis die Dateien übernommen wurden
    await login(member, "max@player.example", PELICAN_PASSWORD);
    const shortId = pelican.uuids.gmod.slice(0, 8);
    await member.goto(`/servers/${shortId}`);
    await expect(
      member.getByText("This server is being imported from Pelican.", { exact: false }),
    ).toBeVisible();
    await expect(member.getByText("The console becomes available once", { exact: false })).toBeVisible();
    await member.goto(`/servers/${shortId}/files`);
    await expect(member.getByText("Files become available once", { exact: false })).toBeVisible();
  });
});
