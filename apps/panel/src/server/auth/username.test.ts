import { describe, expect, it, vi } from "vitest";
import { usernameSchema } from "@gsp/shared";

vi.mock("server-only", () => ({}));
vi.mock("../db", () => ({ db: () => ({}) }));

const { slugifyUsername } = await import("./username");

describe("slugifyUsername", () => {
  it("erzeugt gültige Benutzernamen", () => {
    const cases: [string, string][] = [
      ["LostEvo", "lostevo"],
      ["Jürgen Größe", "jurgen-grosse"],
      ["__x.y__", "x-y"],
      ["ab", "user-ab0"],
      ["🎮", "user0000"],
      ["a".repeat(40), "a".repeat(24)],
    ];
    for (const [input, expected] of cases) {
      const slug = slugifyUsername(input);
      expect(slug).toBe(expected);
      expect(usernameSchema.safeParse(slug).success).toBe(true);
    }
  });
});
