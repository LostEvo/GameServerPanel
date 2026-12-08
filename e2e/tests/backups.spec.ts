import { expect, test } from "@playwright/test";
import { adminPage, unique } from "./helpers";

test.describe("Backup-Ziele", () => {
  test("S3-Ziel anlegen, prüfen, bearbeiten und löschen", async ({ browser }) => {
    const { page, close } = await adminPage(browser);
    try {
      await page.goto("/admin/backup-targets");
      // Das lokale Ziel legt die Migration an
      await expect(page.getByRole("link", { name: /Lokal \(Node\)\s*Standard/ })).toBeVisible();

      const name = unique("s3-");
      await page.getByRole("link", { name: "Neues Ziel" }).click();
      await page.fill("#name", name);
      await page.getByRole("combobox", { name: "Anbieter" }).click();
      await page.getByRole("option", { name: "Minio" }).click();
      await page.fill("#bucket", "gsp-backups");
      await page.fill("#folder", "/panel/");
      await page.fill("#accessKeyId", "minio-user");
      await page.fill("#secretAccessKey", "minio-secret");
      await page.fill("#retentionCount", "3");
      await page.getByRole("button", { name: "Ziel anlegen" }).click();
      await expect(page.getByText("Für diesen Anbieter ist ein Endpunkt nötig")).toBeVisible();

      await page.fill("#endpoint", "https://minio.example.com");
      await page.fill("#secretAccessKey", "minio-secret");
      await page.getByRole("button", { name: "Ziel anlegen" }).click();
      await page.waitForURL(/\/admin\/backup-targets\/[^/]+\?created=1$/);
      await expect(page.getByText("Backup-Ziel angelegt.")).toBeVisible();
      // Geheimnisse werden nie ausgegeben; leer lassen behält sie
      await expect(page.locator("#secretAccessKey")).toHaveValue("");
      await expect(page.getByText("Gespeichert. Leer lassen, um es zu behalten.")).toBeVisible();
      await expect(page.locator("#folder")).toHaveValue("panel");
      await page.fill("#retentionDays", "30");
      await page.getByRole("button", { name: "Speichern" }).click();
      await expect(page.getByText("Backup-Ziel gespeichert.")).toBeVisible();

      await page.goto("/admin/backup-targets");
      const row = page.getByRole("row", { name: new RegExp(name) });
      await expect(row).toContainText("gsp-backups/panel");
      await expect(row).toContainText("3 neueste · 30 Tage");
      await expect(row).toContainText("Bereit");

      // Zum Standard machen und zurück: das lokale Ziel wird wieder Standard
      await row.getByRole("link").click();
      await page.getByRole("switch", { name: "Standardziel" }).click();
      await page.getByRole("button", { name: "Speichern" }).click();
      await expect(page.getByText("Backup-Ziel gespeichert.")).toBeVisible();
      await expect(page.getByRole("button", { name: "Löschen" })).toHaveCount(0);
      await page.goto("/admin/backup-targets");
      await page.getByRole("link", { name: /Lokal \(Node\)/ }).click();
      await page.getByRole("switch", { name: "Standardziel" }).click();
      await page.getByRole("button", { name: "Speichern" }).click();
      await expect(page.getByText("Backup-Ziel gespeichert.")).toBeVisible();

      await page.goto("/admin/backup-targets");
      await page
        .getByRole("row", { name: new RegExp(name) })
        .getByRole("link")
        .click();
      await page.getByRole("button", { name: "Löschen" }).click();
      await page.getByRole("alertdialog").getByRole("button", { name: "Löschen" }).click();
      await page.waitForURL(/\/admin\/backup-targets$/);
      await expect(page.getByRole("row", { name: new RegExp(name) })).toHaveCount(0);

      await page.goto("/admin/activity?group=admin");
      await expect(page.getByText(`Backup-Ziel ${name} gelöscht`)).toBeVisible();
    } finally {
      await close();
    }
  });

  test("OneDrive-Ziel leitet mit PKCE zum Microsoft-Login", async ({ browser }) => {
    const { page, close } = await adminPage(browser);
    try {
      const name = unique("onedrive-");
      await page.goto("/admin/backup-targets/new");
      await page.fill("#name", name);
      await page.getByRole("combobox", { name: "Typ" }).click();
      await page.getByRole("option", { name: "OneDrive" }).click();
      const redirectUri = await page.getByRole("textbox", { name: "Redirect-URI" }).inputValue();
      expect(redirectUri).toMatch(/\/api\/backup-targets\/oauth\/callback$/);
      await page.fill("#clientId", "00000000-0000-4000-8000-000000000001");
      await page.fill("#clientSecret", "entra-secret");
      await page.getByRole("button", { name: "Ziel anlegen" }).click();
      await page.waitForURL(/\/admin\/backup-targets\/([^/?]+)/);
      await expect(page.getByText("Noch nicht verbunden.", { exact: false })).toBeVisible();

      // Nicht verbunden: kann nicht Standard werden
      await page.getByRole("switch", { name: "Standardziel" }).click();
      await page.getByRole("button", { name: "Speichern" }).click();
      await expect(page.getByText("Das Standardziel muss nutzbar sein.", { exact: false })).toBeVisible();

      const connect = page.getByRole("link", { name: "Mit Microsoft verbinden" });
      const href = await connect.getAttribute("href");
      const response = await page.request.get(href ?? "", { maxRedirects: 0 });
      expect(response.status()).toBe(303);
      const location = new URL(response.headers().location ?? "");
      expect(location.origin).toBe("https://login.microsoftonline.com");
      expect(location.searchParams.get("client_id")).toBe("00000000-0000-4000-8000-000000000001");
      expect(location.searchParams.get("code_challenge_method")).toBe("S256");
      expect(location.searchParams.get("redirect_uri")).toBe(redirectUri);
      expect(location.searchParams.get("scope")).toContain("offline_access");

      // Rücksprung mit falschem state wird abgelehnt
      await page.goto(`/api/backup-targets/oauth/callback?state=falsch&code=x`);
      await expect(page.getByText("Die Anmeldung ist abgelaufen", { exact: false })).toBeVisible();

      await page.getByRole("button", { name: "Löschen" }).click();
      await page.getByRole("alertdialog").getByRole("button", { name: "Löschen" }).click();
      await page.waitForURL(/\/admin\/backup-targets$/);
    } finally {
      await close();
    }
  });

  test("Remote-API für Backups verlangt den Node-Token", async ({ request }) => {
    const uuid = "0b6f2d4e-8a1c-4e3b-9d5f-7a2c1e0b4d6f";
    expect((await request.get(`/api/remote/backups/${uuid}`)).status()).toBe(401);
    const report = await request.post(`/api/remote/backups/${uuid}`, {
      headers: { Authorization: "Bearer AAAAAAAAAAAAAAAA.falschfalschfalschfalsch" },
      data: { successful: true, bytes: 1 },
    });
    expect(report.status()).toBe(401);
  });
});
