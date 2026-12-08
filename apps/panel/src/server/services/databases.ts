import "server-only";
import { Prisma, type DatabaseHost, type ServerDatabase } from "@gsp/db";
import { databaseName, type DatabaseCreateInput } from "@gsp/shared";
import { databaseUsername, decryptSecret, encryptSecret, generateDatabasePassword } from "@gsp/shared/server";
import { logActivity, type ActivityEvent } from "../activity";
import type { ServerAccess } from "../auth/server-access";
import { createHostDatabase, dropHostDatabase, setHostDatabasePassword } from "../database-host-client";
import { db } from "../db";
import { env } from "../env";
import { getRequestMeta } from "../request";
import { hostAccess, hostErrorKind } from "./database-hosts";

export interface DatabaseRow {
  id: string;
  /** Vollständiger Name auf dem Host */
  database: string;
  username: string;
  remote: string;
  maxConnections: number;
  host: { name: string; address: string; port: number };
  createdAt: Date;
}

export interface DatabaseOverview {
  databases: DatabaseRow[];
  limit: number;
  /** Es gibt einen Host, der für diesen Server Datenbanken aufnimmt */
  hostAvailable: boolean;
}

export type DatabaseError =
  "not_found" | "disabled" | "limit" | "no_host" | "exists" | "host_unreachable" | "host_error";

export type DatabaseResult<T = undefined> =
  { status: "ok"; data: T } | { status: "error"; error: DatabaseError; detail?: string };

type DatabaseWithHost = ServerDatabase & { host: DatabaseHost };

function toRow(row: DatabaseWithHost): DatabaseRow {
  return {
    id: row.id,
    database: row.database,
    username: row.username,
    remote: row.remote,
    maxConnections: row.maxConnections,
    host: { name: row.host.name, address: row.host.host, port: row.host.port },
    createdAt: row.createdAt,
  };
}

function hostFailure(error: unknown): DatabaseResult<never> {
  const kind = hostErrorKind(error);
  const detail = error instanceof Error ? error.message.slice(0, 300) : undefined;
  if (kind === "exists") {
    return { status: "error", error: "exists", detail };
  }
  return { status: "error", error: kind === "unreachable" ? "host_unreachable" : "host_error", detail };
}

async function logDatabaseEvent(
  access: ServerAccess,
  event: ActivityEvent,
  database: Pick<ServerDatabase, "id" | "database">,
): Promise<void> {
  const meta = await getRequestMeta();
  await logActivity({
    event,
    actorId: access.current.user.id,
    serverId: access.server.id,
    ip: meta.ip,
    properties: { databaseId: database.id, name: database.database },
  });
}

/**
 * Host für eine neue Datenbank: zuerst Hosts, die an die Node des Servers gebunden sind, sonst Hosts ohne
 * Node; darunter der mit den wenigsten Datenbanken, der sein Limit noch nicht erreicht hat.
 */
async function pickHost(nodeId: string): Promise<DatabaseHost | null> {
  const hosts = await db().databaseHost.findMany({
    where: { OR: [{ nodeId }, { nodeId: null }] },
    include: { _count: { select: { databases: true } } },
  });
  const free = hosts.filter(
    (host) => host.maxDatabases === null || host._count.databases < host.maxDatabases,
  );
  const sorted = free.sort(
    (a, b) =>
      Number(a.nodeId === null) - Number(b.nodeId === null) ||
      a._count.databases - b._count.databases ||
      a.name.localeCompare(b.name),
  );
  return sorted[0] ?? null;
}

export async function listDatabases(access: ServerAccess): Promise<DatabaseOverview | null> {
  const server = await db().server.findUnique({
    where: { id: access.server.id },
    select: { nodeId: true, databaseLimit: true },
  });
  if (!server) {
    return null;
  }
  const [rows, host] = await Promise.all([
    db().serverDatabase.findMany({
      where: { serverId: access.server.id },
      orderBy: { createdAt: "asc" },
      include: { host: true },
    }),
    pickHost(server.nodeId),
  ]);
  return { databases: rows.map(toRow), limit: server.databaseLimit, hostAvailable: host !== null };
}

async function findDatabase(access: ServerAccess, id: string): Promise<DatabaseWithHost | null> {
  return db().serverDatabase.findFirst({
    where: { id, serverId: access.server.id },
    include: { host: true },
  });
}

export async function getDatabase(access: ServerAccess, id: string): Promise<DatabaseRow | null> {
  const row = await findDatabase(access, id);
  return row ? toRow(row) : null;
}

/** Legt Datenbank und Benutzer auf einem passenden Host an. */
export async function createDatabase(
  access: ServerAccess,
  input: DatabaseCreateInput,
): Promise<DatabaseResult<{ id: string }>> {
  const server = await db().server.findUnique({
    where: { id: access.server.id },
    select: { id: true, shortId: true, nodeId: true, databaseLimit: true },
  });
  if (!server) {
    return { status: "error", error: "not_found" };
  }
  if (server.databaseLimit <= 0) {
    return { status: "error", error: "disabled" };
  }
  if ((await db().serverDatabase.count({ where: { serverId: server.id } })) >= server.databaseLimit) {
    return { status: "error", error: "limit" };
  }
  const host = await pickHost(server.nodeId);
  const credentials = host ? hostAccess(host) : null;
  if (!host || !credentials) {
    return { status: "error", error: "no_host" };
  }
  const name = databaseName(server.shortId, input.name);
  const password = generateDatabasePassword();
  let row: ServerDatabase;
  try {
    // Erst den Eintrag: Die eindeutigen Namen pro Host verhindern, dass zwei Anfragen dasselbe anlegen.
    row = await db().serverDatabase.create({
      data: {
        serverId: server.id,
        hostId: host.id,
        database: name,
        username: databaseUsername(server.shortId),
        password: encryptSecret(password, env().APP_KEY),
        remote: input.remote,
      },
    });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      return { status: "error", error: "exists" };
    }
    throw error;
  }
  try {
    await createHostDatabase(credentials, {
      database: row.database,
      username: row.username,
      password,
      remote: row.remote,
      maxConnections: row.maxConnections,
    });
  } catch (error) {
    await db().serverDatabase.deleteMany({ where: { id: row.id } });
    return hostFailure(error);
  }
  await logDatabaseEvent(access, "server:database.created", row);
  return { status: "ok", data: { id: row.id } };
}

/** Passwort im Klartext; nur mit database.view-password */
export async function revealDatabasePassword(
  access: ServerAccess,
  id: string,
): Promise<DatabaseResult<{ password: string }>> {
  const row = await findDatabase(access, id);
  if (!row) {
    return { status: "error", error: "not_found" };
  }
  try {
    return { status: "ok", data: { password: decryptSecret(row.password, env().APP_KEY) } };
  } catch {
    return { status: "error", error: "host_error", detail: "Das gespeicherte Passwort ist nicht lesbar." };
  }
}

/** Setzt ein neues Zufallspasswort auf dem Host und im Panel. */
export async function rotateDatabasePassword(
  access: ServerAccess,
  id: string,
): Promise<DatabaseResult<{ password: string }>> {
  const row = await findDatabase(access, id);
  if (!row) {
    return { status: "error", error: "not_found" };
  }
  const credentials = hostAccess(row.host);
  if (!credentials) {
    return { status: "error", error: "host_error" };
  }
  const password = generateDatabasePassword();
  try {
    await setHostDatabasePassword(credentials, { username: row.username, remote: row.remote, password });
  } catch (error) {
    return hostFailure(error);
  }
  await db().serverDatabase.update({
    where: { id: row.id },
    data: { password: encryptSecret(password, env().APP_KEY) },
  });
  await logDatabaseEvent(access, "server:database.password.rotated", row);
  return { status: "ok", data: { password } };
}

/** Löscht auf dem Host und im Panel; ist der Host nicht erreichbar, bleibt der Eintrag bestehen. */
export async function deleteDatabase(access: ServerAccess, id: string): Promise<DatabaseResult> {
  const row = await findDatabase(access, id);
  if (!row) {
    return { status: "error", error: "not_found" };
  }
  const credentials = hostAccess(row.host);
  if (!credentials) {
    return { status: "error", error: "host_error" };
  }
  try {
    await dropHostDatabase(credentials, row);
  } catch (error) {
    return hostFailure(error);
  }
  await db().serverDatabase.deleteMany({ where: { id: row.id } });
  await logDatabaseEvent(access, "server:database.deleted", row);
  return { status: "ok", data: undefined };
}

/**
 * Beim Löschen eines Servers: Datenbanken auf den Hosts entfernen. Fehler werden zurückgegeben, aber
 * halten das Löschen des Servers nicht auf (die Einträge verschwinden mit dem Server).
 */
export async function dropServerDatabases(serverId: string): Promise<{ database: string; error: string }[]> {
  const rows = await db().serverDatabase.findMany({ where: { serverId }, include: { host: true } });
  const failures: { database: string; error: string }[] = [];
  for (const row of rows) {
    const credentials = hostAccess(row.host);
    try {
      if (!credentials) {
        throw new Error("Zugang zum Host nicht lesbar");
      }
      await dropHostDatabase(credentials, row);
    } catch (error) {
      failures.push({
        database: row.database,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
  return failures;
}
