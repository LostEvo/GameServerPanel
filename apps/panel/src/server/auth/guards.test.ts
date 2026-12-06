import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("../mail/mailer", () => ({ isMailEnabled: () => false }));
vi.mock("../settings", () => ({ getAllSettings: () => Promise.resolve({}) }));
vi.mock("./session", () => ({ getCurrentSession: () => Promise.resolve(null) }));

const { safeRedirectTarget } = await import("./guards");

describe("safeRedirectTarget", () => {
  it("erlaubt nur interne Pfade", () => {
    expect(safeRedirectTarget("/admin/users?page=2")).toBe("/admin/users?page=2");
    expect(safeRedirectTarget("https://evil.example")).toBe("/");
    expect(safeRedirectTarget("//evil.example")).toBe("/");
    expect(safeRedirectTarget("/\\evil.example")).toBe("/");
    expect(safeRedirectTarget(null, "/account")).toBe("/account");
  });
});
