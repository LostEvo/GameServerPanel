import { describe, expect, it } from "vitest";
import { cn, MAX_PAGE, parsePage } from "./utils";

describe("cn", () => {
  it("führt Klassen zusammen und löst Konflikte auf", () => {
    expect(cn("px-2 py-1", "px-4")).toBe("py-1 px-4");
    expect(cn("text-sm", false, "text-md")).toBe("text-md");
    expect(cn("text-fg", "text-md")).toBe("text-fg text-md");
    expect(cn("bg-panel", { "bg-overlay": true })).toBe("bg-overlay");
  });
});

describe("parsePage", () => {
  it("liest gültige Seiten und begrenzt sie", () => {
    expect(parsePage(undefined)).toBe(1);
    expect(parsePage("3")).toBe(3);
    expect(parsePage("0")).toBe(1);
    expect(parsePage("-2")).toBe(1);
    expect(parsePage("abc")).toBe(1);
    expect(parsePage("99999999")).toBe(MAX_PAGE);
  });
});
