import { describe, expect, it } from "vitest";
import { fqdnSchema, ipAddressSchema, nodeCapacity, nodeState, parsePortList } from "./nodes";

describe("parsePortList", () => {
  it("liest Einzelports und Bereiche", () => {
    expect(parsePortList("25565, 27015-27017\n30000")).toEqual({
      ok: true,
      ports: [25565, 27015, 27016, 27017, 30000],
    });
  });
  it("entfernt Doppelte und sortiert", () => {
    expect(parsePortList("27016 27015-27016")).toEqual({ ok: true, ports: [27015, 27016] });
  });
  it("lehnt falsche Formate und Bereiche ab", () => {
    expect(parsePortList("")).toEqual({ ok: false, error: "format" });
    expect(parsePortList("abc")).toMatchObject({ ok: false, error: "format", detail: "abc" });
    expect(parsePortList("80")).toMatchObject({ ok: false, error: "range" });
    expect(parsePortList("30000-29999")).toMatchObject({ ok: false, error: "range" });
    expect(parsePortList("65530-65536")).toMatchObject({ ok: false, error: "range" });
  });
  it("begrenzt die Anzahl", () => {
    expect(parsePortList("20000-20999")).toMatchObject({ ok: true });
    expect(parsePortList("20000-21000")).toEqual({ ok: false, error: "too_many" });
  });
});

describe("Node-Hilfen", () => {
  it("erkennt Online-Status", () => {
    const now = Date.now();
    expect(nodeState(null, now)).toBe("never");
    expect(nodeState(new Date(now - 60_000), now)).toBe("online");
    expect(nodeState(new Date(now - 10 * 60_000), now)).toBe("offline");
  });
  it("prüft FQDN und IP", () => {
    expect(fqdnSchema.safeParse("Node1.LostEvo.de").data).toBe("node1.lostevo.de");
    expect(fqdnSchema.safeParse("127.0.0.1").success).toBe(true);
    expect(fqdnSchema.safeParse("https://node1.lostevo.de").success).toBe(false);
    expect(fqdnSchema.safeParse("-bad.example").success).toBe(false);
    expect(ipAddressSchema.safeParse("2001:db8::1").success).toBe(true);
    expect(ipAddressSchema.safeParse("300.1.1.1").success).toBe(false);
  });
  it("rechnet Überbuchung ein", () => {
    expect(nodeCapacity(1000, 0)).toBe(1000);
    expect(nodeCapacity(1000, 50)).toBe(1500);
    expect(nodeCapacity(1000, -10)).toBe(900);
  });
});
