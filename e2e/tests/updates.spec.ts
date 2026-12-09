import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { adminPage, unique } from "./helpers";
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

  test("Node per Installationsbefehl einrichten", async ({ browser }) => {
    const { page, close } = await adminPage(browser);
    try {
      const location = unique("inst-");
      await page.goto("/admin/locations");
      await page.getByRole("button", { name: "Standort anlegen" }).first().click();
      const locationDialog = page.getByRole("dialog");
      await locationDialog.locator("#short").fill(location);
      await locationDialog.getByRole("button", { name: "Anlegen" }).click();
      await expect(page.getByText("Standort angelegt.")).toBeVisible();

      const nodeName = unique("inst-");
      await page.goto("/admin/nodes/new");
      await page.fill("#name", nodeName);
      await page.getByRole("combobox", { name: "Standort" }).click();
      await page.getByRole("option", { name: location }).click();
      await page.fill("#fqdn", "127.0.0.1");
      await page.fill("#daemonPort", "9");
      await page.fill("#memory", "4096");
      await page.fill("#disk", "10000");
      await page.getByRole("button", { name: "Node anlegen" }).click();
      await page.waitForURL(/\/admin\/nodes\/[^/]+\/configuration/);

      // Ohne Daemon-Dateien gibt es keinen Befehl, nur den Hinweis
      await expect(page.getByText("Noch keine Daemon-Dateien")).toBeVisible();

      const binary = Buffer.from("#!/bin/sh\necho gsp-daemon e2e\n");
      const unit = Buffer.from("[Unit]\nDescription=e2e\n");
      const entry = (name: string, data: Buffer) => ({
        name,
        sha256: createHash("sha256").update(data).digest("hex"),
        size: data.length,
      });
      await mkdir(join(dir, "daemon"), { recursive: true });
      await writeFile(join(dir, "daemon", "gsp-daemon-linux-amd64"), binary);
      await writeFile(join(dir, "daemon", "gsp-daemon.service"), unit);
      await writeJson("daemon/manifest.json", {
        version: "9.9.9",
        binaries: { "linux-amd64": entry("gsp-daemon-linux-amd64", binary) },
        service: entry("gsp-daemon.service", unit),
      });
      await page.reload();
      await page.getByRole("button", { name: "Installationsbefehl erzeugen" }).click();
      const field = page.getByRole("textbox", { name: "Installationsbefehl" });
      await expect(field).toHaveValue(/sudo bash -s -- gspi_/);
      const command = await field.inputValue();
      const token = /(gspi_[A-Za-z0-9_-]{32})$/.exec(command)?.[1] ?? "";
      expect(token).not.toBe("");

      const script = await page.request.get("/api/install/node");
      expect(script.ok()).toBe(true);
      expect(await script.text()).toContain('main "$@" </dev/null');

      // Falsches Token, dann das richtige genau einmal
      const wrong = await page.request.get("/api/install/node/config", {
        headers: { Authorization: `Bearer gspi_${"x".repeat(32)}` },
      });
      expect(wrong.status()).toBe(401);
      const config = await page.request.get("/api/install/node/config", {
        headers: { Authorization: `Bearer ${token}` },
      });
      expect(config.status()).toBe(200);
      const yaml = await config.text();
      const tokenId = /^token_id: "(.+)"$/m.exec(yaml)?.[1] ?? "";
      const nodeToken = /^token: "(.+)"$/m.exec(yaml)?.[1] ?? "";
      expect(tokenId).not.toBe("");
      const again = await page.request.get("/api/install/node/config", {
        headers: { Authorization: `Bearer ${token}` },
      });
      expect(again.status()).toBe(401);

      // Mit dem Node-Token aus der Konfiguration lädt das Skript die Binary
      const file = await page.request.get("/api/remote/daemon/files/gsp-daemon-linux-amd64", {
        headers: { Authorization: `Bearer ${tokenId}.${nodeToken}` },
      });
      expect(file.status()).toBe(200);
      expect(Buffer.from(await file.body()).equals(binary)).toBe(true);

      await page.goto("/admin/activity");
      await expect(page.getByText(`Installationsbefehl für Node ${nodeName} erzeugt`)).toBeVisible();
      await expect(page.getByText(`Node ${nodeName} per Installationsbefehl eingerichtet`)).toBeVisible();
    } finally {
      await close();
    }
  });
});
