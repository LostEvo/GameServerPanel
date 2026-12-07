import { describe, expect, it } from "vitest";
import { hashPassword, verifyPassword } from "./password";

describe("Passwörter", () => {
  it("hasht mit argon2id und prüft korrekt", async () => {
    const hash = await hashPassword("richtig-langes-passwort");
    expect(hash.startsWith("$argon2id$")).toBe(true);
    expect(await verifyPassword(hash, "richtig-langes-passwort")).toEqual({
      valid: true,
      needsRehash: false,
    });
    expect(await verifyPassword(hash, "falsch")).toEqual({ valid: false, needsRehash: false });
  });

  it("akzeptiert importierte bcrypt-Hashes und verlangt Rehash", async () => {
    // bcrypt von "password" mit Kostenfaktor 10, wie ihn Pelican/Laravel erzeugt ($2y$)
    const laravelHash = "$2y$10$92IXUNpkjO0rOQ5byMi.Ye4oKoEa3Ro9llC/.og/at2.uheWG/igi";
    expect(await verifyPassword(laravelHash, "password")).toEqual({ valid: true, needsRehash: true });
    expect(await verifyPassword(laravelHash, "Password")).toEqual({ valid: false, needsRehash: false });
  });

  it("lehnt unbekannte Formate ab", async () => {
    expect(await verifyPassword("md5:abc", "abc")).toEqual({ valid: false, needsRehash: false });
  });
});
