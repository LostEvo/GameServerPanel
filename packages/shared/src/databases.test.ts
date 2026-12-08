import { describe, expect, it } from "vitest";
import {
  databaseConnectionString,
  databaseCreateSchema,
  databaseHostSchema,
  databaseName,
  quoteIdentifier,
} from "./databases";
import { databaseUsername, generateDatabasePassword } from "./server/databases";

describe("Datenbanken", () => {
  it("bildet Namen mit dem Präfix des Servers", () => {
    expect(databaseName("1a2b3c4d", "darkrp")).toBe("s1a2b3c4d_darkrp");
    expect(databaseName("1a2b3c4d", "x".repeat(60))).toHaveLength(64);
    expect(databaseUsername("1a2b3c4d", Buffer.from("abcdef", "hex").subarray(0, 3))).toBe(
      "u1a2b3c4d_abcdef",
    );
    expect(databaseUsername("1a2b3c4d").length).toBeLessThanOrEqual(32);
  });

  it("erzeugt Passwörter nur aus Buchstaben und Ziffern", () => {
    const password = generateDatabasePassword();
    expect(password).toMatch(/^[A-Za-z0-9]{32}$/);
    expect(generateDatabasePassword()).not.toBe(password);
  });

  it("prüft Eingaben", () => {
    expect(databaseCreateSchema.parse({ name: "darkrp" })).toEqual({ name: "darkrp", remote: "%" });
    expect(databaseCreateSchema.safeParse({ name: "dark-rp" }).success).toBe(false);
    expect(databaseCreateSchema.safeParse({ name: "a`b" }).success).toBe(false);
    expect(databaseCreateSchema.safeParse({ name: "ok", remote: "10.0.0.%" }).success).toBe(true);
    expect(databaseCreateSchema.safeParse({ name: "ok", remote: "192.168.1.0/255.255.255.0" }).success).toBe(
      true,
    );
    expect(databaseCreateSchema.safeParse({ name: "ok", remote: "x' OR 1" }).success).toBe(false);
    const host = {
      name: "db",
      host: "db.example.com",
      port: "3306",
      username: "gsp",
      password: "",
      maxDatabases: null,
      nodeId: null,
    };
    expect(databaseHostSchema.parse(host).port).toBe(3306);
    expect(databaseHostSchema.safeParse({ ...host, username: "a'b" }).success).toBe(false);
  });

  it("setzt Bezeichner nur geprüft in Backticks", () => {
    expect(quoteIdentifier("s1a2b3c4d_darkrp")).toBe("`s1a2b3c4d_darkrp`");
    expect(() => quoteIdentifier("a`b")).toThrow();
  });

  it("baut eine Verbindungs-URL", () => {
    expect(
      databaseConnectionString({
        host: "db.example.com",
        port: 3306,
        username: "u",
        password: "p@ss",
        database: "d",
      }),
    ).toBe("mysql://u:p%40ss@db.example.com:3306/d");
  });
});
