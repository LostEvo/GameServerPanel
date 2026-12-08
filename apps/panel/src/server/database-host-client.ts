import { createConnection, type Connection } from "mariadb";
import { DATABASE_GRANTS, quoteIdentifier } from "@gsp/shared";

/**
 * Verbindung zu einem Datenbank-Host (MariaDB oder MySQL) mit dem Admin-Zugang des Hosts. Werte gehen
 * als Platzhalter in die Befehle; Bezeichner (Datenbanknamen) nur nach Prüfung über quoteIdentifier.
 */

export interface DatabaseHostAccess {
  host: string;
  port: number;
  username: string;
  password: string;
}

export interface HostDatabase {
  database: string;
  username: string;
  password: string;
  remote: string;
  /** 0 = keine Grenze */
  maxConnections: number;
}

export type DatabaseHostErrorKind = "unreachable" | "auth" | "permission" | "exists" | "other";

export class DatabaseHostError extends Error {
  readonly kind: DatabaseHostErrorKind;

  constructor(kind: DatabaseHostErrorKind, message: string) {
    super(message);
    this.name = "DatabaseHostError";
    this.kind = kind;
  }
}

const CONNECT_TIMEOUT_MS = 5000;
const QUERY_TIMEOUT_MS = 15_000;

/** Fehlercodes von MariaDB/MySQL, die wir unterscheiden */
const AUTH_ERRORS = new Set(["ER_ACCESS_DENIED_ERROR", "ER_DBACCESS_DENIED_ERROR"]);
const PERMISSION_ERRORS = new Set([
  "ER_SPECIFIC_ACCESS_DENIED_ERROR",
  "ER_TABLEACCESS_DENIED_ERROR",
  "ER_CANT_CREATE_USER_WITH_GRANT",
  "ER_PASSWORD_NO_MATCH",
]);
const EXISTS_ERRORS = new Set(["ER_DB_CREATE_EXISTS", "ER_CANNOT_USER"]);

function translate(error: unknown): DatabaseHostError {
  if (error instanceof DatabaseHostError) {
    return error;
  }
  const code = typeof error === "object" && error !== null && "code" in error ? String(error.code) : "";
  const message = error instanceof Error ? error.message : String(error);
  if (AUTH_ERRORS.has(code)) {
    return new DatabaseHostError("auth", message);
  }
  if (PERMISSION_ERRORS.has(code)) {
    return new DatabaseHostError("permission", message);
  }
  if (EXISTS_ERRORS.has(code)) {
    return new DatabaseHostError("exists", message);
  }
  if (
    [
      "ECONNREFUSED",
      "ENOTFOUND",
      "EHOSTUNREACH",
      "ETIMEDOUT",
      "ER_CONNECTION_TIMEOUT",
      "ER_GET_CONNECTION_TIMEOUT",
    ].includes(code) ||
    /connect|timeout/i.test(message)
  ) {
    return new DatabaseHostError("unreachable", message);
  }
  return new DatabaseHostError("other", message);
}

export async function withDatabaseHost<T>(
  access: DatabaseHostAccess,
  run: (connection: Connection) => Promise<T>,
): Promise<T> {
  let connection: Connection | null = null;
  try {
    connection = await createConnection({
      host: access.host,
      port: access.port,
      user: access.username,
      password: access.password,
      connectTimeout: CONNECT_TIMEOUT_MS,
      queryTimeout: QUERY_TIMEOUT_MS,
      multipleStatements: false,
      // MySQL 8 mit caching_sha2_password ohne TLS braucht den öffentlichen Schlüssel des Servers
      allowPublicKeyRetrieval: true,
    });
    return await run(connection);
  } catch (error) {
    throw translate(error);
  } finally {
    await connection?.end().catch(() => undefined);
  }
}

/** Prüft Verbindung und Rechte: Der Zugang muss Benutzer anlegen und Rechte weitergeben dürfen. */
export async function testDatabaseHost(access: DatabaseHostAccess): Promise<{ version: string }> {
  return withDatabaseHost(access, async (connection) => {
    const rows: { version: string }[] = await connection.query("SELECT VERSION() AS version");
    const grants: Record<string, string>[] = await connection.query("SHOW GRANTS FOR CURRENT_USER()");
    const text = grants
      .map((row) => Object.values(row).join(" "))
      .join("\n")
      .toUpperCase();
    const global = /ON \*\.\* TO/.test(text) && /WITH GRANT OPTION/.test(text);
    const canCreateUser = /ALL PRIVILEGES ON \*\.\*/.test(text) || /CREATE USER/.test(text);
    if (!global || !canCreateUser) {
      throw new DatabaseHostError(
        "permission",
        "Der Zugang braucht globale Rechte mit GRANT OPTION und CREATE USER.",
      );
    }
    return { version: rows[0]?.version ?? "" };
  });
}

/** Legt Datenbank und Benutzer an; schlägt ein Schritt fehl, wird alles Angelegte wieder entfernt. */
export async function createHostDatabase(access: DatabaseHostAccess, database: HostDatabase): Promise<void> {
  await withDatabaseHost(access, async (connection) => {
    const name = quoteIdentifier(database.database);
    let createdDatabase = false;
    let createdUser = false;
    try {
      await connection.query(`CREATE DATABASE ${name} CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
      createdDatabase = true;
      await connection.query(
        `CREATE USER ?@? IDENTIFIED BY ? WITH MAX_USER_CONNECTIONS ${String(Math.trunc(database.maxConnections))}`,
        [database.username, database.remote, database.password],
      );
      createdUser = true;
      await connection.query(`GRANT ${DATABASE_GRANTS.join(", ")} ON ${name}.* TO ?@?`, [
        database.username,
        database.remote,
      ]);
    } catch (error) {
      if (createdUser) {
        await connection
          .query("DROP USER IF EXISTS ?@?", [database.username, database.remote])
          .catch(() => undefined);
      }
      if (createdDatabase) {
        await connection.query(`DROP DATABASE IF EXISTS ${name}`).catch(() => undefined);
      }
      throw error;
    }
  });
}

export async function setHostDatabasePassword(
  access: DatabaseHostAccess,
  database: Pick<HostDatabase, "username" | "remote" | "password">,
): Promise<void> {
  await withDatabaseHost(access, async (connection) => {
    await connection.query("ALTER USER ?@? IDENTIFIED BY ?", [
      database.username,
      database.remote,
      database.password,
    ]);
  });
}

/** Entfernt Datenbank und Benutzer; was es schon nicht mehr gibt, ist kein Fehler. */
export async function dropHostDatabase(
  access: DatabaseHostAccess,
  database: Pick<HostDatabase, "database" | "username" | "remote">,
): Promise<void> {
  await withDatabaseHost(access, async (connection) => {
    await connection.query("DROP USER IF EXISTS ?@?", [database.username, database.remote]);
    await connection.query(`DROP DATABASE IF EXISTS ${quoteIdentifier(database.database)}`);
  });
}
