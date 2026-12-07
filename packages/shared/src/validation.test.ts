import { describe, expect, it } from "vitest";
import { emailSchema, passwordSchema, usernameSchema } from "./validation";

describe("Eingaben", () => {
  it("normalisiert Benutzernamen", () => {
    expect(usernameSchema.parse("  LostEvo ")).toBe("lostevo");
    expect(usernameSchema.safeParse("lost.evo").success).toBe(false);
    expect(usernameSchema.safeParse("_admin").success).toBe(false);
    expect(usernameSchema.safeParse("ab").success).toBe(false);
  });

  it("normalisiert E-Mails und prüft Passwortlänge", () => {
    expect(emailSchema.parse(" Admin@Example.DE ")).toBe("admin@example.de");
    expect(emailSchema.safeParse("kein-mail").success).toBe(false);
    expect(passwordSchema.safeParse("kurz").success).toBe(false);
    expect(passwordSchema.safeParse("lang-genug-123").success).toBe(true);
  });
});
