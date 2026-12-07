import { expect, test } from "@playwright/test";
import { ADMIN, adminPage, createMember, unique } from "./helpers";

test.describe("Anmeldung und Administration", () => {
  test("lehnt falsche Passwörter ab und protokolliert den Versuch", async ({ page, browser }) => {
    // Fehlversuche für unbekannte Namen werden bewusst nicht gespeichert, nur die für echte Konten
    await page.goto("/login");
    await page.fill("#identifier", ADMIN.username);
    await page.fill("#password", "falsches-passwort");
    await page.click("button[type=submit]");
    await expect(page.getByText("E-Mail/Benutzername oder Passwort ist falsch.")).toBeVisible();

    const admin = await adminPage(browser);
    try {
      await admin.page.goto(`/admin/activity?group=auth&actor=${ADMIN.username}`);
      await expect(admin.page.getByText("Anmeldung fehlgeschlagen").first()).toBeVisible();
    } finally {
      await admin.close();
    }
  });

  test("Standort anlegen erscheint im Aktivitätsprotokoll", async ({ browser }) => {
    const short = unique("e2e-");
    const { page, close } = await adminPage(browser);
    try {
      await page.goto("/admin/locations");
      await page.getByRole("button", { name: "Standort anlegen" }).first().click();
      const dialog = page.getByRole("dialog");
      await dialog.locator("#short").fill(short);
      await dialog.locator("#description").fill("Angelegt von Playwright");
      await dialog.getByRole("button", { name: "Anlegen" }).click();
      await expect(page.getByText("Standort angelegt.")).toBeVisible();
      await expect(page.getByRole("cell", { name: short }).first()).toBeVisible();

      await page.goto("/admin/activity?group=admin");
      await expect(page.getByText(`Standort ${short} angelegt`)).toBeVisible();
      await page.goto(`/admin/activity?actor=${ADMIN.username}&group=admin`);
      await expect(page.getByText(`Standort ${short} angelegt`)).toBeVisible();
      await page.goto("/admin/activity?actor=niemand-heisst-so");
      await expect(page.getByText("Keine Einträge für diesen Filter.")).toBeVisible();
    } finally {
      await close();
    }
  });

  test("Mitglieder sehen keinen Admin-Bereich und nur ihre eigene Aktivität", async ({
    page: member,
    browser,
  }) => {
    const username = unique("mitglied");
    const { page, close } = await adminPage(browser);
    try {
      await createMember(page, member, username, "Mitglied-Passwort-1");
      await expect(member).toHaveURL(/\/servers$/);
      // Kein Admin-Eintrag „Aktivität“ in der Seitenleiste, aber der Konto-Reiter
      await expect(member.getByRole("link", { name: "Aktivität" })).toHaveCount(0);
      await expect(member.getByText("Administration")).toHaveCount(0);
      await member.goto("/account");
      await expect(member.getByRole("link", { name: "Aktivität" })).toHaveCount(1);

      const forbidden = await member.goto("/admin/activity");
      expect(forbidden?.status()).toBe(403);

      await member.goto("/account/activity");
      await expect(member.getByText("Passwort über einen Reset-Link neu gesetzt")).toBeVisible();
      await expect(member.getByText("Angemeldet").first()).toBeVisible();
      await expect(member.getByText(/Standort .* angelegt/)).toHaveCount(0);

      await page.goto(`/admin/activity?actor=${username}`);
      await expect(page.getByText("Angemeldet").first()).toBeVisible();
      await expect(page.getByText(`Nutzer ${username} angelegt`)).toHaveCount(0);
      await page.goto("/admin/activity?group=admin");
      await expect(page.getByText(`Nutzer ${username} angelegt`)).toBeVisible();
    } finally {
      await close();
    }
  });
});
