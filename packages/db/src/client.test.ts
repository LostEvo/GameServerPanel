import { describe, expect, it } from "vitest";
import { poolConfigFromUrl } from "./client";

describe("poolConfigFromUrl", () => {
  it("liest alle Bestandteile inkl. kodierter Zeichen", () => {
    expect(poolConfigFromUrl("mysql://gsp:p%40ss%3Aw@db.local:3307/panel?connection_limit=5")).toMatchObject({
      host: "db.local",
      port: 3307,
      user: "gsp",
      password: "p@ss:w",
      database: "panel",
      connectionLimit: 5,
    });
  });

  it("setzt Standardwerte", () => {
    expect(poolConfigFromUrl("mariadb://root:x@localhost/gsp", 3)).toMatchObject({
      port: 3306,
      connectionLimit: 3,
    });
  });

  it("lehnt falsche URLs ab", () => {
    expect(() => poolConfigFromUrl("postgres://a:b@localhost/x")).toThrow(/mysql/);
    expect(() => poolConfigFromUrl("mysql://a:b@localhost/")).toThrow(/Datenbanknamen/);
  });
});
