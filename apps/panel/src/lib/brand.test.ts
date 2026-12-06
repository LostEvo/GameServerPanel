import { describe, expect, it } from "vitest";
import { brandInitials } from "./brand";

describe("brandInitials", () => {
  it("nimmt Anfangsbuchstaben bzw. Großbuchstaben", () => {
    expect(brandInitials("GameServerPanel")).toBe("GS");
    expect(brandInitials("Lost Evo Hosting")).toBe("LE");
    expect(brandInitials("panel")).toBe("PA");
    expect(brandInitials("  ")).toBe("");
  });
});
