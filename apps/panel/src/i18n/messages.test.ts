import { describe, expect, it } from "vitest";
import de from "../../messages/de.json";
import en from "../../messages/en.json";

function flatten(value: unknown, prefix = ""): string[] {
  if (typeof value !== "object" || value === null) {
    return [prefix];
  }
  return Object.entries(value).flatMap(([key, child]) => flatten(child, prefix ? `${prefix}.${key}` : key));
}

function placeholders(message: string): string[] {
  return Array.from(message.matchAll(/\{(\w+)\s*[,}]/g), (match) => match[1] ?? "").sort();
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
});
