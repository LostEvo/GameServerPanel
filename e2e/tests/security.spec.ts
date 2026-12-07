import { expect, test } from "@playwright/test";

test.describe("Sicherheit", () => {
  test("leitet geschützte Seiten zum Login und lehnt APIs ohne Anmeldung ab", async ({ page, request }) => {
    await page.goto("/admin/users");
    await expect(page).toHaveURL(/\/login\?next=%2Fadmin%2Fusers$/);

    const state = await request.get("/api/servers/abcdef12/state");
    expect(state.status()).toBe(401);
    const remote = await request.post("/api/remote/activity", { data: { events: [] } });
    expect(remote.status()).toBe(401);
  });

  test("setzt Sicherheits-Header und versieht alle Skripte mit dem Nonce", async ({ page }) => {
    const response = await page.goto("/login");
    const headers = response?.headers() ?? {};
    expect(headers["x-frame-options"]).toBe("DENY");
    expect(headers["x-content-type-options"]).toBe("nosniff");
    expect(headers["referrer-policy"]).toBe("strict-origin-when-cross-origin");
    const csp = headers["content-security-policy"] ?? "";
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("object-src 'none'");
    const nonce = /'nonce-([^']+)'/.exec(csp)?.[1];
    expect(nonce).toBeTruthy();

    const nonces = await page.evaluate(() => Array.from(document.scripts, (script) => script.nonce));
    expect(nonces.length).toBeGreaterThan(0);
    expect(new Set(nonces)).toEqual(new Set([nonce]));

    // Ein zweiter Aufruf bekommt einen neuen Nonce
    const again = await page.goto("/login");
    expect(again?.headers()["content-security-policy"]).not.toContain(`'nonce-${nonce ?? ""}'`);
  });

  test("blockiert eingeschleuste Inline-Handler", async ({ page }) => {
    await page.goto("/login");
    const result = await page.evaluate(async () => {
      const violations: string[] = [];
      document.addEventListener("securitypolicyviolation", (event) =>
        violations.push(event.violatedDirective),
      );
      document.body.insertAdjacentHTML(
        "beforeend",
        '<img src="/gibt-es-nicht.png" onerror="window.__xss = true" alt="">',
      );
      await new Promise((resolve) => setTimeout(resolve, 1000));
      return { executed: "__xss" in window, violations };
    });
    expect(result.executed).toBe(false);
    expect(result.violations.some((directive) => directive.startsWith("script-src"))).toBe(true);
  });

  test("meldet einen gesunden Zustand", async ({ request }) => {
    const response = await request.get("/api/health");
    expect(response.status()).toBe(200);
    const body = (await response.json()) as { status: string; checks: { migrations: { pending: boolean } } };
    expect(body.status).toBe("ok");
    expect(body.checks.migrations.pending).toBe(false);
    expect(response.headers()["cache-control"]).toContain("no-store");
  });
});
