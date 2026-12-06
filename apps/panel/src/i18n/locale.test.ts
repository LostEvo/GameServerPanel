import { describe, expect, it } from "vitest";
import { localeFromAcceptLanguage, resolveLocale } from "./locale";

describe("Sprachauswahl", () => {
  it("bevorzugt das Cookie", () => {
    expect(resolveLocale("en", "de-DE,de;q=0.9")).toBe("en");
  });

  it("wertet Accept-Language mit Gewichtung aus", () => {
    expect(localeFromAcceptLanguage("fr-FR,fr;q=0.9,en;q=0.8,de;q=0.7")).toBe("en");
    expect(localeFromAcceptLanguage("de;q=0.5,en;q=0.9")).toBe("en");
    expect(localeFromAcceptLanguage("fr,es")).toBeNull();
  });

  it("fällt auf Deutsch zurück", () => {
    expect(resolveLocale("xx", null)).toBe("de");
    expect(resolveLocale(undefined, "")).toBe("de");
  });
});
