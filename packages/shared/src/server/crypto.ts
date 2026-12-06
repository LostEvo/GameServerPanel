import { createCipheriv, createDecipheriv, createHash, randomBytes, timingSafeEqual } from "node:crypto";

const ALGORITHM = "aes-256-gcm";
const IV_LENGTH = 12;
const TAG_LENGTH = 16;
const VERSION_PREFIX = "v1:";

/** Liest den APP_KEY (Base64, 32 Byte) ein. Mit ihm werden Geheimnisse in der Datenbank verschlüsselt. */
export function parseAppKey(value: string): Buffer {
  const key = Buffer.from(value, "base64");
  if (key.length !== 32) {
    throw new Error("APP_KEY muss 32 Byte lang und Base64-kodiert sein (z. B. `openssl rand -base64 32`).");
  }
  return key;
}

/** Verschlüsselt einen Text mit AES-256-GCM. Ergebnis: "v1:" + base64url(iv | tag | ciphertext). */
export function encryptSecret(plaintext: string, key: Buffer): string {
  const iv = randomBytes(IV_LENGTH);
  const cipher = createCipheriv(ALGORITHM, key, iv, { authTagLength: TAG_LENGTH });
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return VERSION_PREFIX + Buffer.concat([iv, tag, ciphertext]).toString("base64url");
}

export function decryptSecret(payload: string, key: Buffer): string {
  if (!payload.startsWith(VERSION_PREFIX)) {
    throw new Error("Unbekanntes Format für verschlüsselte Daten.");
  }
  const raw = Buffer.from(payload.slice(VERSION_PREFIX.length), "base64url");
  if (raw.length < IV_LENGTH + TAG_LENGTH) {
    throw new Error("Verschlüsselte Daten sind beschädigt.");
  }
  const iv = raw.subarray(0, IV_LENGTH);
  const tag = raw.subarray(IV_LENGTH, IV_LENGTH + TAG_LENGTH);
  const ciphertext = raw.subarray(IV_LENGTH + TAG_LENGTH);
  const decipher = createDecipheriv(ALGORITHM, key, iv, { authTagLength: TAG_LENGTH });
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
}

/** Zufälliges Token, URL-sicher. 32 Byte ergeben 43 Zeichen. */
export function generateToken(bytes = 32): string {
  return randomBytes(bytes).toString("base64url");
}

/** Zufällige Kennung aus Kleinbuchstaben und Ziffern, z. B. für Kurz-IDs und Token-Präfixe. */
export function generateId(length: number): string {
  const alphabet = "abcdefghijklmnopqrstuvwxyz0123456789";
  const limit = 256 - (256 % alphabet.length);
  let result = "";
  while (result.length < length) {
    for (const byte of randomBytes(length * 2)) {
      if (byte < limit && result.length < length) {
        result += alphabet.charAt(byte % alphabet.length);
      }
    }
  }
  return result;
}

/** Tokens werden nur als SHA-256-Hash gespeichert. */
export function hashToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

/** Vergleich in konstanter Zeit, unabhängig von der Länge der Eingaben. */
export function safeEqual(a: string, b: string): boolean {
  const left = createHash("sha256").update(a, "utf8").digest();
  const right = createHash("sha256").update(b, "utf8").digest();
  return timingSafeEqual(left, right);
}
