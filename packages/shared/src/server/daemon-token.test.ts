import { generateKeyPairSync, sign } from "node:crypto";
import { describe, expect, it } from "vitest";
import { deriveDaemonSigningKey, readDaemonToken, signDaemonToken } from "./daemon-token";

const appKey = Buffer.alloc(32, 7);
const input = {
  issuer: "https://gsp.example.test",
  userId: "ck3x0d1q50000u8l2b1z9a7wq",
  nodeUuid: "760d1212-33de-4874-a780-0842a062804b",
  serverUuid: "9f1c2b7e-4d3a-4f5b-8c6d-1e2f3a4b5c6d",
  permissions: ["control.console.read"],
  purpose: "console" as const,
};

describe("Daemon-Tokens", () => {
  it("leitet den Schlüssel deterministisch aus dem APP_KEY ab", () => {
    const first = deriveDaemonSigningKey(appKey);
    const second = deriveDaemonSigningKey(Buffer.alloc(32, 7));
    expect(second.publicKeyBase64).toBe(first.publicKeyBase64);
    expect(first.publicKeyBase64).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(first.kid).toHaveLength(16);
    expect(deriveDaemonSigningKey(Buffer.alloc(32, 8)).kid).not.toBe(first.kid);
  });

  it("signiert Tokens, die sich prüfen lassen", () => {
    const key = deriveDaemonSigningKey(appKey);
    const now = new Date("2026-12-06T12:00:00Z");
    const { token, claims } = signDaemonToken(key, { ...input, now });
    expect(claims.iat).toBe(now.getTime() / 1000);
    expect(claims.exp - claims.iat).toBe(600);
    expect(readDaemonToken(key, token)).toEqual(claims);
    expect(claims.purpose).toBe("console");
    expect(claims.path).toBeUndefined();
    const download = signDaemonToken(key, { ...input, purpose: "download", path: "/server.properties", now });
    expect(readDaemonToken(key, download.token)).toMatchObject({
      purpose: "download",
      path: "/server.properties",
    });
    expect(signDaemonToken(key, input).claims.jti).not.toBe(claims.jti);
  });

  it("lehnt veränderte und fremd signierte Tokens ab", () => {
    const key = deriveDaemonSigningKey(appKey);
    const { token } = signDaemonToken(key, input);
    const [head, body, signature] = token.split(".") as [string, string, string];
    const forged = Buffer.from(
      JSON.stringify({ ...JSON.parse(Buffer.from(body, "base64url").toString()), sub: "admin" }),
    ).toString("base64url");
    expect(readDaemonToken(key, `${head}.${forged}.${signature}`)).toBeNull();
    const other = generateKeyPairSync("ed25519");
    const foreign = sign(null, Buffer.from(`${head}.${body}`), other.privateKey).toString("base64url");
    expect(readDaemonToken(key, `${head}.${body}.${foreign}`)).toBeNull();
    expect(readDaemonToken(deriveDaemonSigningKey(Buffer.alloc(32, 9)), token)).toBeNull();
    expect(readDaemonToken(key, "kein.token")).toBeNull();
  });

  it("begrenzt die Laufzeit", () => {
    const key = deriveDaemonSigningKey(appKey);
    expect(() => signDaemonToken(key, { ...input, lifetimeSeconds: 901 })).toThrow();
    expect(() => signDaemonToken(key, { ...input, lifetimeSeconds: 0 })).toThrow();
  });
});
