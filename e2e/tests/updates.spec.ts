import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { adminPage } from "./helpers";
import { E2E_UPDATE_DIR } from "./update-dir";

const dir = E2E_UPDATE_DIR;

async function writeJson(name: string, value: unknown) {
  await writeFile(join(dir, name), `${JSON.stringify(value)}\n`);
}

/** Der einzige wartende Auftrag; der Test erwartet genau einen. */
async function onlyRequest(): Promise<{ name: string; body: unknown }> {
  const files = await inboxFiles();
  expect(files).toHaveLength(1);
  const name = files[0] ?? "";
  return { name, body: JSON.parse(await readFile(join(dir, "inbox", name), "utf8")) };
}

async function inboxFiles(): Promise<string[]> {
  return (await readdir(join(dir, "inbox"))).filter((name) => name.endsWith(".json"));
}

test.describe("Updates", () => {
  test.beforeEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });
  test.afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  test("Ohne Update-Dienst erscheint die Anleitung", async ({ browser }) => {
    const { page, close } = await adminPage(browser);
    try {
      await page.goto("/admin/updates");
      await expect(page.getByRole("heading", { name: "Updates", level: 1 })).toBeVisible();
      await expect(page.getByText("Update-Dienst nicht eingerichtet")).toBeVisible();
      await expect(page.getByText("sudo ./deploy/update.sh install")).toBeVisible();
      await expect(page.getByRole("button", { name: "Jetzt aktualisieren" })).toHaveCount(0);
    } finally {
      await close();
    }
  });

  test("Panel-Update per Knopf beauftragen", async ({ browser }) => {
    await mkdir(join(dir, "inbox"), { recursive: true });
    const now = new Date().toISOString();
    await writeJson("updater.json", { mode: "git", installedAt: now });
    await writeJson("state.json", {
      mode: "git",
      current: "1.0.0-3-gabc1234",
      latest: "1.0.0-5-gdef5678",
      updateAvailable: true,
      behind: 2,
      commits: [
        { sha: "def5678aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", subject: "Neue Funktion für Backups" },
        { sha: "ccc0000aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", subject: "Fehler im Dateimanager behoben" },
      ],
      checkedAt: now,
      error: null,
    });
    const { page, close } = await adminPage(browser);
    try {
      await page.goto("/admin/updates");
      await expect(page.getByText("1.0.0-3-gabc1234")).toBeVisible();
      await expect(page.getByText("2 Commits neuer")).toBeVisible();
      await expect(page.getByText("Neue Funktion für Backups")).toBeVisible();

      await page.getByRole("button", { name: "Nach Updates suchen" }).click();
      await expect(page.getByText("Die Suche nach Updates läuft.")).toBeVisible();
      await expect.poll(inboxFiles).toHaveLength(1);
      const check = await onlyRequest();
      expect(check.body).toMatchObject({ action: "check" });
      // Ein wartender Auftrag sperrt die Knöpfe
      await expect(page.getByText("Auftrag wartet")).toBeVisible();
      await expect(page.getByRole("button", { name: "Jetzt aktualisieren" })).toBeDisabled();

      // deploy/update.sh hat den Auftrag übernommen
      await rm(join(dir, "inbox", check.name));
      await page.reload();
      await page.getByRole("button", { name: "Jetzt aktualisieren" }).click();
      const dialog = page.getByRole("alertdialog");
      await expect(dialog.getByText("wechselt auf 1.0.0-5-gdef5678")).toBeVisible();
      await dialog.getByRole("button", { name: "Jetzt aktualisieren" }).click();
      await expect(page.getByText("Das Update startet.", { exact: false })).toBeVisible();
      await expect.poll(inboxFiles).toHaveLength(1);
      const update = await onlyRequest();
      expect(update.body).toMatchObject({ action: "update" });

      // Fehlgeschlagener Lauf mit Protokoll
      await rm(join(dir, "inbox", update.name));
      await writeJson("status.json", {
        id: "x",
        action: "update",
        state: "failed",
        message: "Panel-Start fehlgeschlagen (Exit-Code 1). Details im Protokoll.",
        from: "1.0.0-3-gabc1234",
        to: "1.0.0-5-gdef5678",
        startedAt: now,
        finishedAt: now,
      });
      await writeFile(join(dir, "update.log"), "==> Baue Images\nfehler: build kaputt\n");
      await page.reload();
      await expect(page.getByText("Update fehlgeschlagen")).toBeVisible();
      await page.getByText("Protokoll des letzten Laufs").click();
      await expect(page.getByText("fehler: build kaputt")).toBeVisible();
      await expect(
        page.getByText("Noch keine Daemon-Version bereitgestellt.", { exact: false }),
      ).toBeVisible();
    } finally {
      await close();
    }
  });
});
