import { describe, expect, it } from "vitest";
import { aggregateMetrics, toTimeline, type MetricPoint } from "./metrics";

const MINUTE = 60_000;
const base = Date.UTC(2026, 11, 6, 12, 0, 0);

function point(offsetMinutes: number, cpu: number, net = 6000): MetricPoint {
  return {
    ts: new Date(base + offsetMinutes * MINUTE),
    cpu,
    memUsed: 100 * cpu,
    memTotal: 1000,
    diskUsed: 500,
    diskTotal: 2000,
    netRx: net,
    netTx: net / 2,
  };
}

describe("aggregateMetrics", () => {
  it("mittelt Auslastung und summiert Netzverkehr je Fenster", () => {
    const result = aggregateMetrics([point(0, 10), point(1, 30), point(15, 50)], 15 * MINUTE);
    expect(result).toHaveLength(2);
    expect(result[0]).toMatchObject({ cpu: 20, memUsed: 2000, netRx: 12_000, netTx: 6000, memTotal: 1000 });
    expect(result[0]?.ts.getTime()).toBe(base);
    expect(result[1]).toMatchObject({ cpu: 50, netRx: 6000 });
  });
});

describe("toTimeline", () => {
  it("füllt Lücken mit null und rechnet Netz in Byte/s um", () => {
    const slots = toTimeline([point(0, 10), point(2, 30)], base, base + 3 * MINUTE, MINUTE, MINUTE);
    expect(slots.map((slot) => slot.cpu)).toEqual([10, null, 30, null]);
    expect(slots[0]?.netRx).toBe(100);
  });
  it("bildet Mittelwerte über mehrere Punkte pro Slot", () => {
    const slots = toTimeline([point(0, 10), point(1, 30)], base, base + 4 * MINUTE, 5 * MINUTE, MINUTE);
    expect(slots).toHaveLength(1);
    expect(slots[0]).toMatchObject({ cpu: 20, netRx: 100 });
  });
});
