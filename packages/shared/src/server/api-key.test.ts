import { describe, expect, it } from "vitest";
import { bearerToken, createApiKeyToken, ipAllowed, isValidIpEntry, parseApiKeyToken } from "./api-key";

describe("API-Keys", () => {
  it("erzeugt Keys, die sich wieder zuordnen lassen", () => {
    const key = createApiKeyToken();
    expect(key.token).toMatch(/^gsp_[a-z0-9]{8}\.[A-Za-z0-9_-]{43}$/);
    expect(parseApiKeyToken(key.token)).toEqual({ prefix: key.prefix, secretHash: key.keyHash });
  });

  it("lehnt fremde Formate ab", () => {
    expect(parseApiKeyToken("ptlc_abc")).toBeNull();
    expect(parseApiKeyToken(`${createApiKeyToken().token}x`)).toBeNull();
  });

  it("liest nur Bearer-Header", () => {
    expect(bearerToken("Bearer gsp_x.y")).toBe("gsp_x.y");
    expect(bearerToken("bearer  gsp_x.y ")).toBe("gsp_x.y");
    expect(bearerToken("Basic abc")).toBeNull();
    expect(bearerToken(null)).toBeNull();
  });
});

describe("IP-Freigaben", () => {
  it("prüft Einträge", () => {
    expect(isValidIpEntry("203.0.113.7")).toBe(true);
    expect(isValidIpEntry("203.0.113.0/24")).toBe(true);
    expect(isValidIpEntry("2001:db8::/32")).toBe(true);
    expect(isValidIpEntry("203.0.113.0/33")).toBe(false);
    expect(isValidIpEntry("example.com")).toBe(false);
    expect(isValidIpEntry("1.2.3.4/8/1")).toBe(false);
  });

  it("erlaubt ohne Liste alles und sonst nur passende Adressen", () => {
    expect(ipAllowed([], null)).toBe(true);
    expect(ipAllowed(["203.0.113.0/24"], "203.0.113.99")).toBe(true);
    expect(ipAllowed(["203.0.113.0/24"], "198.51.100.1")).toBe(false);
    expect(ipAllowed(["2001:db8::/32"], "2001:db8::1")).toBe(true);
    expect(ipAllowed(["203.0.113.7"], "203.0.113.7")).toBe(true);
    // Ohne bekannte Client-IP (Proxy nicht vertrauenswürdig) gilt eine Liste als nicht erfüllt
    expect(ipAllowed(["203.0.113.7"], null)).toBe(false);
  });
});
