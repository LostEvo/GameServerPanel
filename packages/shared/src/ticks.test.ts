import { describe, expect, it } from "vitest";
import { byteTicks } from "./ticks";

const MiB = 1024 ** 2;

describe("byteTicks", () => {
  it("liefert runde Schritte in der passenden Einheit", () => {
    expect(byteTicks(5.7 * MiB)).toEqual([0, 2, 4, 6].map((value) => value * MiB));
    expect(byteTicks(900 * MiB)).toEqual([0, 250, 500, 750, 1000].map((value) => value * MiB));
  });

  it("deckt das Maximum ab und beginnt bei 0", () => {
    const ticks = byteTicks(123_456);
    expect(ticks[0]).toBe(0);
    expect(ticks.at(-1)).toBeGreaterThanOrEqual(123_456);
  });

  it("nutzt bei sehr kleinen Werten ganze Bytes", () => {
    expect(byteTicks(1.4)).toEqual([0, 1, 2]);
    expect(byteTicks(3)).toEqual([0, 1, 2, 3]);
  });

  it("fällt bei fehlenden Daten auf eine Mindestskala zurück", () => {
    expect(byteTicks(0)).toEqual([0, 1024]);
    expect(byteTicks(Number.NaN)).toEqual([0, 1024]);
  });
});
