import { describe, expect, it } from "vitest";
import de from "../../messages/de.json";
import en from "../../messages/en.json";
import { icuPlaceholders as placeholders } from "./icu-placeholders";

function flatten(value: unknown, prefix = ""): string[] {
  if (typeof value !== "object" || value === null) {
    return [prefix];
  }
  return Object.entries(value).flatMap(([key, child]) => flatten(child, prefix ? `${prefix}.${key}` : key));
}

function lookup(messages: unknown, path: string): unknown {
  return path.split(".").reduce<unknown>((node, key) => (node as Record<string, unknown>)[key], messages);
}

describe("Übersetzungen", () => {
  const deKeys = flatten(de).sort();
  const enKeys = flatten(en).sort();

  it("haben in beiden Sprachen dieselben Schlüssel", () => {
    expect(enKeys).toEqual(deKeys);
  });

  it("nutzen in beiden Sprachen dieselben Platzhalter", () => {
    for (const key of deKeys) {
      const deMessage = lookup(de, key);
      const enMessage = lookup(en, key);
      expect(typeof deMessage, key).toBe("string");
      expect(new Set(placeholders(String(enMessage))), key).toEqual(new Set(placeholders(String(deMessage))));
    }
  });

  it("liest Platzhalter auch aus plural- und select-Zweigen", () => {
    expect(placeholders("{count, plural, one {# Eintrag} other {# Einträge}} von {user}")).toEqual([
      "count",
      "user",
    ]);
    expect(placeholders("{section, select, build {Ressourcen} other {{name} geändert}}")).toEqual([
      "name",
      "section",
    ]);
    expect(placeholders("'{escaped}' {real}")).toEqual(["real"]);
    expect(placeholders("the server's {section, select, other {settings}}")).toEqual(["section"]);
  });
});
