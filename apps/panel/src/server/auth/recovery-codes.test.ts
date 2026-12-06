import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("../db", () => ({ db: () => ({}) }));

const { generateRecoveryCode, normalizeRecoveryCode } = await import("./recovery-codes");

describe("Recovery-Codes", () => {
  it("haben das Format xxxxx-xxxxx ohne verwechselbare Zeichen", () => {
    for (let index = 0; index < 50; index += 1) {
      expect(generateRecoveryCode()).toMatch(/^[a-hjkmnp-z2-9]{5}-[a-hjkmnp-z2-9]{5}$/);
    }
  });

  it("normalisiert Eingaben", () => {
    expect(normalizeRecoveryCode(" ABCDE fghjk ")).toBe("abcde-fghjk");
    expect(normalizeRecoveryCode("abcde-fghjk")).toBe("abcde-fghjk");
    expect(normalizeRecoveryCode("abc")).toBe("abc");
  });
});
