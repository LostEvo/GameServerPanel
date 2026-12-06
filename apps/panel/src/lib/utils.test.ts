import { describe, expect, it } from "vitest";
import { cn } from "./utils";

describe("cn", () => {
  it("führt Klassen zusammen und löst Konflikte auf", () => {
    expect(cn("px-2 py-1", "px-4")).toBe("py-1 px-4");
    expect(cn("text-sm", false, "text-md")).toBe("text-md");
    expect(cn("text-fg", "text-md")).toBe("text-fg text-md");
    expect(cn("bg-panel", { "bg-overlay": true })).toBe("bg-overlay");
  });
});
