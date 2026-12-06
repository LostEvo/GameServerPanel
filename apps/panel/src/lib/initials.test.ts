import { describe, expect, it } from "vitest";
import { initials } from "./initials";

describe("initials", () => {
  it("nimmt die ersten Buchstaben von bis zu zwei Teilen", () => {
    expect(initials("max mustermann")).toBe("MM");
    expect(initials("lost_evo.admin")).toBe("LE");
    expect(initials("admin")).toBe("A");
  });
});
