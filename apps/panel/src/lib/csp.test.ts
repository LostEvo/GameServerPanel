import { describe, expect, it } from "vitest";
import { buildContentSecurityPolicy, createNonce } from "./csp";

function directive(policy: string, name: string): string | undefined {
  return policy.split("; ").find((entry) => entry === name || entry.startsWith(`${name} `));
}

describe("Content-Security-Policy", () => {
  it("erlaubt Skripte nur mit Nonce und verbietet Einbetten", () => {
    const policy = buildContentSecurityPolicy({ nonce: "abc", development: false, https: true });
    expect(directive(policy, "script-src")).toBe("script-src 'self' 'nonce-abc' 'strict-dynamic'");
    expect(directive(policy, "frame-ancestors")).toBe("frame-ancestors 'none'");
    expect(directive(policy, "object-src")).toBe("object-src 'none'");
    expect(directive(policy, "connect-src")).toBe("connect-src 'self' https: wss:");
    expect(directive(policy, "upgrade-insecure-requests")).toBeDefined();
    expect(policy).not.toContain("unsafe-eval");
  });

  it("lockert nur für Entwicklung und HTTP", () => {
    const policy = buildContentSecurityPolicy({ nonce: "abc", development: true, https: false });
    expect(directive(policy, "script-src")).toContain("'unsafe-eval'");
    expect(directive(policy, "connect-src")).toBe("connect-src 'self' https: wss: http: ws:");
    expect(directive(policy, "upgrade-insecure-requests")).toBeUndefined();
  });

  it("erzeugt zufällige Nonces", () => {
    const first = createNonce();
    expect(first).toMatch(/^[A-Za-z0-9+/]{22}==$/);
    expect(createNonce()).not.toBe(first);
  });
});
