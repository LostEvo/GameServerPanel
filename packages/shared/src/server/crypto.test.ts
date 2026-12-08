import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  decryptSecret,
  encryptSecret,
  generateId,
  generateToken,
  hashToken,
  parseAppKey,
  safeEqual,
} from "./crypto";

const key = randomBytes(32);

describe("Verschlüsselung", () => {
  it("verschlüsselt und entschlüsselt verlustfrei", () => {
    const secret = "smtp-passwört-🔐";
    const encrypted = encryptSecret(secret, key);
    expect(encrypted.startsWith("v1:")).toBe(true);
    expect(encrypted).not.toContain(secret);
    expect(decryptSecret(encrypted, key)).toBe(secret);
  });

  it("erzeugt bei jedem Aufruf einen anderen Ciphertext", () => {
    expect(encryptSecret("a", key)).not.toBe(encryptSecret("a", key));
  });

  it("erkennt Manipulation und falsche Schlüssel", () => {
    const encrypted = encryptSecret("geheim", key);
    // Ein Byte des Ciphertexts kippen (immer eine echte Änderung, anders als das Ersetzen von Zeichen)
    const raw = Buffer.from(encrypted.slice(3), "base64url");
    raw[raw.length - 1] = (raw[raw.length - 1] ?? 0) ^ 0x01;
    const tampered = `v1:${raw.toString("base64url")}`;
    expect(() => decryptSecret(tampered, key)).toThrow();
    expect(() => decryptSecret(encrypted, randomBytes(32))).toThrow();
    expect(() => decryptSecret("v0:abc", key)).toThrow();
  });

  it("prüft die Länge des APP_KEY", () => {
    expect(parseAppKey(key.toString("base64")).equals(key)).toBe(true);
    expect(() => parseAppKey(randomBytes(16).toString("base64"))).toThrow(/32 Byte/);
  });
});

describe("Tokens", () => {
  it("erzeugt URL-sichere Tokens und IDs", () => {
    expect(generateToken()).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(generateId(8)).toMatch(/^[a-z0-9]{8}$/);
  });

  it("hasht deterministisch und vergleicht sicher", () => {
    expect(hashToken("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    expect(safeEqual("token", "token")).toBe(true);
    expect(safeEqual("token", "token2")).toBe(false);
  });
});
