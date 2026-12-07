import { createHmac, generateKeyPairSync, randomBytes } from "node:crypto";
import { expect, type Browser, type Page } from "@playwright/test";

/** Root-Admin aus dem Seed (SEED_ADMIN_*); ohne 2FA, damit sich die Tests anmelden können. */
export const ADMIN = {
  username: process.env.E2E_ADMIN_USERNAME ?? "e2e-admin",
  password: process.env.E2E_ADMIN_PASSWORD ?? "E2E-Admin-Passwort-1",
};

/** Gespeicherte Admin-Sitzung aus tests/admin.setup.ts */
export const ADMIN_STATE = ".auth/admin.json";

/** Neue Seite mit der Admin-Sitzung; der Aufrufer schließt sie mit `close()`. */
export async function adminPage(browser: Browser): Promise<{ page: Page; close: () => Promise<void> }> {
  const context = await browser.newContext({ storageState: ADMIN_STATE });
  return { page: await context.newPage(), close: () => context.close() };
}

/** Eindeutiges Suffix pro Lauf, damit Tests gegen dieselbe Datenbank wiederholt laufen können. */
export function unique(prefix: string): string {
  return `${prefix}${randomBytes(3).toString("hex")}`;
}

export async function login(page: Page, identifier: string, password: string): Promise<void> {
  await page.goto("/login");
  await page.fill("#identifier", identifier);
  await page.fill("#password", password);
  await page.click("button[type=submit]");
  await page.waitForURL((url) => !url.pathname.startsWith("/login"));
}

export async function logout(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Benutzermenü" }).click();
  await page.getByRole("menuitem", { name: "Abmelden" }).click();
  await page.waitForURL(/\/login$/);
}

/**
 * Legt als Admin einen Nutzer ohne Passwort an und setzt das Passwort über den Einrichtungslink
 * in einer eigenen Browser-Sitzung. Danach ist `page` als dieser Nutzer angemeldet.
 */
export async function createMember(
  admin: Page,
  page: Page,
  username: string,
  password: string,
): Promise<void> {
  await admin.goto("/admin/users/new");
  await admin.fill("#email", `${username}@example.com`);
  await admin.fill("#username", username);
  await admin.getByRole("button", { name: "Nutzer anlegen" }).click();
  const link = admin.locator('input[aria-label="Einrichtungslink"]');
  await expect(link).toBeVisible();
  await page.goto(await link.inputValue());
  await page.fill("#password", password);
  await page.fill("#passwordConfirm", password);
  await page.click("button[type=submit]");
  await page.waitForURL(/\/login\?reset=1/);
  await login(page, username, password);
}

function base32Decode(input: string): Buffer {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = "";
  for (const char of input.replace(/=+$/, "").toUpperCase()) {
    bits += alphabet.indexOf(char).toString(2).padStart(5, "0");
  }
  const bytes: number[] = [];
  for (let index = 0; index + 8 <= bits.length; index += 8) {
    bytes.push(Number.parseInt(bits.slice(index, index + 8), 2));
  }
  return Buffer.from(bytes);
}

/** TOTP nach RFC 6238 (SHA-1, 30 s, 6 Stellen) wie in Authenticator-Apps. */
export function totp(secret: string, at: number = Date.now()): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(at / 30_000)));
  const hash = createHmac("sha1", base32Decode(secret)).update(counter).digest();
  const offset = (hash.at(-1) ?? 0) & 0xf;
  return String((hash.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, "0");
}

/** Neuer öffentlicher Ed25519-Schlüssel im Format von authorized_keys. */
export function sshPublicKey(comment: string): string {
  const { publicKey } = generateKeyPairSync("ed25519");
  const raw = Buffer.from(publicKey.export({ format: "jwk" }).x ?? "", "base64url");
  const field = (data: Buffer) => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    return Buffer.concat([length, data]);
  };
  const blob = Buffer.concat([field(Buffer.from("ssh-ed25519")), field(raw)]);
  return `ssh-ed25519 ${blob.toString("base64")} ${comment}`;
}
