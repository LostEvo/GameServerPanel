import { randomBytes } from "node:crypto";
import { createConnection } from "mariadb";
import { afterAll, describe, expect, it } from "vitest";
import {
  createHostDatabase,
  DatabaseHostError,
  dropHostDatabase,
  setHostDatabasePassword,
  testDatabaseHost,
  type DatabaseHostAccess,
} from "./database-host-client";

/** Zugang mit globalen Rechten, z. B. mysql://root:root@127.0.0.1:3306 (CI) */
const hostUrl = process.env.TEST_DATABASE_HOST_URL;

function accessFrom(url: string): DatabaseHostAccess {
  const parsed = new URL(url);
  return {
    host: parsed.hostname,
    port: Number(parsed.port || 3306),
    username: decodeURIComponent(parsed.username),
    password: decodeURIComponent(parsed.password),
  };
}

describe.runIf(Boolean(hostUrl))("Datenbank-Host", () => {
  const access = accessFrom(hostUrl ?? "mysql://x@127.0.0.1");
  const marker = randomBytes(4).toString("hex");
  const database = {
    database: `stest${marker}_main`,
    username: `utest${marker}`,
    password: `Pw${randomBytes(12).toString("hex")}`,
    remote: "%",
    maxConnections: 5,
  };

  afterAll(async () => {
    await dropHostDatabase(access, database);
  });

  async function connectAsUser(password: string) {
    return createConnection({
      host: access.host,
      port: access.port,
      user: database.username,
      password,
      database: database.database,
      connectTimeout: 5000,
      allowPublicKeyRetrieval: true,
    });
  }

  it("prüft Verbindung und Rechte", async () => {
    expect((await testDatabaseHost(access)).version).not.toBe("");
    await expect(testDatabaseHost({ ...access, password: "falsch" })).rejects.toMatchObject({ kind: "auth" });
    await expect(testDatabaseHost({ ...access, port: 1 })).rejects.toBeInstanceOf(DatabaseHostError);
  });

  it("legt Datenbank und Benutzer an, der nur seine Datenbank sieht", async () => {
    await createHostDatabase(access, database);
    const connection = await connectAsUser(database.password);
    try {
      await connection.query("CREATE TABLE spieler (id INT PRIMARY KEY, name VARCHAR(32))");
      await connection.query("INSERT INTO spieler VALUES (1, 'max')");
      expect(await connection.query("SELECT name FROM spieler")).toEqual([{ name: "max" }]);
      const databases: { Database: string }[] = await connection.query("SHOW DATABASES");
      expect(databases.map((row) => row.Database).filter((name) => name !== "information_schema")).toEqual([
        database.database,
      ]);
      await expect(connection.query("CREATE DATABASE fremd")).rejects.toThrow();
    } finally {
      await connection.end();
    }
    // Doppelt anlegen scheitert und lässt die vorhandene Datenbank stehen
    await expect(
      createHostDatabase(access, { ...database, username: `uother${marker}` }),
    ).rejects.toMatchObject({
      kind: "exists",
    });
    const again = await connectAsUser(database.password);
    expect(await again.query("SELECT COUNT(*) AS n FROM spieler")).toEqual([{ n: 1n }]);
    await again.end();
  });

  it("setzt ein neues Passwort und löscht alles wieder", async () => {
    const password = `Neu${randomBytes(12).toString("hex")}`;
    await setHostDatabasePassword(access, { ...database, password });
    await expect(connectAsUser(database.password)).rejects.toThrow();
    const connection = await connectAsUser(password);
    await connection.end();

    await dropHostDatabase(access, database);
    await expect(connectAsUser(password)).rejects.toThrow();
    // Ein zweites Löschen ist kein Fehler
    await dropHostDatabase(access, database);
  });
});
