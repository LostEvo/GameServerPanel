import { expect, test } from "@playwright/test";
import { adminPage, unique } from "./helpers";

const WEBHOOK_ID = "112233445566778899";
const WEBHOOK = `https://discord.com/api/webhooks/${WEBHOOK_ID}/e2e-token_abcdefghijklmnopqrstuvwxyz0123456789`;

test.describe("Benachrichtigungen (global)", () => {
  test("Discord-Webhook anlegen, ändern und löschen", async ({ browser }) => {
    const { page, close } = await adminPage(browser);
    try {
      const name = unique("discord-");
      await page.goto("/admin/notifications");
      await page.getByRole("link", { name: "Neuer Webhook" }).first().click();
      await page.waitForURL(/\/admin\/notifications\/new$/);
      // Node-Ereignisse gibt es nur global; die Vorauswahl enthält sie
      await expect(page.getByRole("checkbox", { name: "Node nicht erreichbar" })).toBeChecked();
      await expect(page.getByRole("checkbox", { name: "Backup erstellt" })).not.toBeChecked();

      await page.fill("#name", name);
      await page.fill("#webhookUrl", "https://example.com/api/webhooks/1/abc");
      await page.getByRole("button", { name: "Anlegen" }).click();
      await expect(page.getByText("Keine Discord-Webhook-Adresse.", { exact: false })).toBeVisible();

      await page.fill("#webhookUrl", WEBHOOK);
      await page.getByRole("button", { name: "Anlegen" }).click();
      await page.waitForURL(/\/admin\/notifications\/[^/]+\?created=1$/);
      await expect(page.getByText("Angelegt. Schick eine Testnachricht", { exact: false })).toBeVisible();
      // Die Adresse wird nur maskiert angezeigt, das Feld bleibt leer
      await expect(page.getByText(`discord.com/api/webhooks/${WEBHOOK_ID}/••••••`).first()).toBeVisible();
      await expect(page.locator("#webhookUrl")).toHaveValue("");
      await expect(page.getByText("e2e-token_")).toHaveCount(0);

      // Ohne Ereignis lässt sich nicht speichern
      const checked = page.getByRole("checkbox", { checked: true });
      while ((await checked.count()) > 0) {
        await checked.first().click();
      }
      await page.getByRole("button", { name: "Speichern" }).click();
      await expect(page.getByText("Wähle mindestens ein Ereignis.")).toBeVisible();

      await page.getByRole("checkbox", { name: "Backup erstellt" }).click();
      await page.getByRole("checkbox", { name: "Server abgestürzt" }).click();
      await page.getByRole("button", { name: "Speichern" }).click();
      await expect(page.getByText("Gespeichert.", { exact: true })).toBeVisible();

      await page.goto("/admin/notifications");
      const row = page.getByRole("row", { name: new RegExp(name) });
      await expect(row).toContainText("2 Ereignisse");
      await expect(row).toContainText("Aktiv");
      await expect(row).toContainText("Noch nie");

      await row.getByRole("link").click();
      await page.getByRole("button", { name: "Löschen" }).click();
      await page.getByRole("alertdialog").getByRole("button", { name: "Löschen" }).click();
      await page.waitForURL(/\/admin\/notifications$/);
      await expect(page.getByRole("row", { name: new RegExp(name) })).toHaveCount(0);

      await page.goto("/admin/activity?group=admin");
      await expect(page.getByText(`Globale Benachrichtigung ${name} angelegt`)).toBeVisible();
      await expect(page.getByText(`Globale Benachrichtigung ${name} geändert`)).toBeVisible();
      await expect(page.getByText(`Globale Benachrichtigung ${name} gelöscht`)).toBeVisible();
    } finally {
      await close();
    }
  });
});
