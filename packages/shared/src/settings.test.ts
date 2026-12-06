import { describe, expect, it } from "vitest";
import { defaultSettings, parseSettings } from "./settings";

describe("Einstellungen", () => {
  it("liefert Standardwerte", () => {
    expect(defaultSettings("auth")).toEqual({
      registrationMode: "closed",
      requireEmailVerification: false,
      enforceAdminTwoFactor: false,
      discordLoginEnabled: true,
    });
    expect(defaultSettings("serverDefaults").logRetentionDays).toBe(14);
  });

  it("behält gültige Felder und ersetzt ungültige", () => {
    const parsed = parseSettings("general", { panelName: "LostEvo", defaultLocale: "fr", unknown: 1 });
    expect(parsed).toEqual({ panelName: "LostEvo", logoUrl: null, defaultLocale: "de" });
  });

  it("verkraftet Unsinn aus der Datenbank", () => {
    expect(parseSettings("billing", "kaputt")).toEqual({ enabled: false, currency: "EUR" });
    expect(parseSettings("mail", null).port).toBe(587);
  });
});
