import { expect, test } from "@playwright/test";
import { adminPage, createMember, logout, sshPublicKey, totp, unique } from "./helpers";

test.describe("Konto", () => {
  test("SSH-Schlüssel hinzufügen, prüfen und löschen", async ({ page, browser }) => {
    const username = unique("schluessel");
    const admin = await adminPage(browser);
    try {
      await createMember(admin.page, page, username, "Schluessel-Passwort-1");
    } finally {
      await admin.close();
    }

    await page.goto("/account/ssh-keys");
    await page.fill("#name", "Laptop");
    await page.fill("#publicKey", "ssh-ed25519 kaputt");
    await page.getByRole("button", { name: "Hinzufügen" }).click();
    await expect(page.getByText("Das ist kein gültiger öffentlicher SSH-Schlüssel.")).toBeVisible();

    const key = sshPublicKey(`${username}@laptop`);
    await page.fill("#publicKey", key);
    await page.getByRole("button", { name: "Hinzufügen" }).click();
    await expect(page.getByText("Schlüssel hinzugefügt.")).toBeVisible();
    await expect(page.getByText(/SHA256:/)).toBeVisible();

    await page.fill("#name", "Doppelt");
    await page.fill("#publicKey", key);
    await page.getByRole("button", { name: "Hinzufügen" }).click();
    await expect(page.getByText("Dieser Schlüssel ist bereits gespeichert.")).toBeVisible();

    await page.getByRole("button", { name: "Laptop löschen" }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Löschen" }).click();
    await expect(page.getByText("Noch keine Schlüssel")).toBeVisible();

    await page.goto("/account/activity?group=account");
    await expect(page.getByText("SSH-Schlüssel „Laptop“ hinzugefügt")).toBeVisible();
    await expect(page.getByText("SSH-Schlüssel „Laptop“ gelöscht")).toBeVisible();
  });

  test("Zwei-Faktor-Anmeldung einrichten und mit Wiederherstellungscode anmelden", async ({
    page,
    browser,
  }) => {
    const username = unique("zweifaktor");
    const password = "Zweifaktor-Passwort-1";
    const admin = await adminPage(browser);
    try {
      await createMember(admin.page, page, username, password);
    } finally {
      await admin.close();
    }

    await page.goto("/account/security");
    await page.getByRole("button", { name: "2FA einrichten" }).click();
    const secretField = page.locator('input[aria-label="Schlüssel zur manuellen Eingabe"]');
    await expect(secretField).toBeVisible();
    const secret = await secretField.inputValue();
    await page.fill("#code", "000000");
    await page.getByRole("button", { name: "Aktivieren" }).click();
    await expect(page.getByText("Der Code ist ungültig.")).toBeVisible();
    await page.fill("#code", totp(secret));
    await page.getByRole("button", { name: "Aktivieren" }).click();
    await expect(page.getByRole("button", { name: "Codes gesichert" })).toBeVisible();
    const codes = await page.locator("ul li.data").allTextContents();
    expect(codes).toHaveLength(10);
    await page.getByRole("button", { name: "Codes gesichert" }).click();

    await logout(page);
    await page.fill("#identifier", username);
    await page.fill("#password", password);
    await page.click("button[type=submit]");
    await expect(page).toHaveURL(/\/login\/two-factor/);
    // Ohne zweiten Faktor bleiben alle Seiten gesperrt
    await page.goto("/account");
    await expect(page).toHaveURL(/\/login\/two-factor/);
    // Der Code vom Einrichten wäre ein Replay; deshalb ein Wiederherstellungscode
    await page.getByRole("button", { name: "Recovery-Code verwenden" }).click();
    await page.fill("#code", codes[0] ?? "");
    await page.click("button[type=submit]");
    await expect(page).toHaveURL(/\/servers$/);

    await page.goto("/account/activity");
    await expect(page.getByText("Zwei-Faktor-Anmeldung aktiviert")).toBeVisible();
    await expect(page.getByText("Mit einem Wiederherstellungscode angemeldet")).toBeVisible();
  });
});
