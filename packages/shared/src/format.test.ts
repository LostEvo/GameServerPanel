import { describe, expect, it } from "vitest";
import { formatAddress, formatBytes, formatDuration, formatMebibytes, formatPercent } from "./format";

describe("formatBytes", () => {
  it("nutzt Binärpräfixe und Gebietsschema", () => {
    expect(formatBytes(0)).toBe("0 B");
    expect(formatBytes(1536)).toBe("1,5 KiB");
    expect(formatBytes(1536, "en")).toBe("1.5 KiB");
    expect(formatBytes(5n * 1024n ** 3n)).toBe("5 GiB");
    expect(formatBytes(-1)).toBe("–");
  });

  it("behandelt 0 MiB als unbegrenzt", () => {
    expect(formatMebibytes(0)).toBe("∞");
    expect(formatMebibytes(2048)).toBe("2 GiB");
  });
});

describe("weitere Formate", () => {
  it("formatiert Prozent und Dauer", () => {
    expect(formatPercent(12.345)).toBe("12,3 %");
    expect(formatDuration(93_784)).toBe("1d 2h");
    expect(formatDuration(3_725)).toBe("1h 2m");
    expect(formatDuration(42)).toBe("42s");
  });

  it("setzt IPv6 in Klammern", () => {
    expect(formatAddress("10.0.0.1", 25565)).toBe("10.0.0.1:25565");
    expect(formatAddress("2001:db8::1", 27015)).toBe("[2001:db8::1]:27015");
  });
});
