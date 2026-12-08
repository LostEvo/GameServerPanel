import "server-only";
import { Prisma, type DatabaseHost } from "@gsp/db";
import type { DatabaseHostInput } from "@gsp/shared";
import { decryptSecret, encryptSecret } from "@gsp/shared/server";
import { logActivity } from "../activity";
import type { CurrentSession } from "../auth/session";
import { DatabaseHostError, testDatabaseHost, type DatabaseHostAccess } from "../database-host-client";
import { db } from "../db";
import { env } from "../env";
import { getRequestMeta } from "../request";

export interface DatabaseHostListItem {
  id: string;
  name: string;
  host: string;
  port: number;
  username: string;
  maxDatabases: number | null;
  node: { id: string; name: string } | null;
  databases: number;
}

export interface DatabaseHostDetails extends DatabaseHostListItem {
  hasPassword: boolean;
}

export type DatabaseHostSaveError =
  "name_taken" | "node_not_found" | "password_required" | "unreachable" | "auth" | "permission" | "other";

export type DatabaseHostResult<T = undefined> =
  | { status: "ok"; data: T }
  | { status: "error"; error: DatabaseHostSaveError | "not_found" | "in_use"; detail?: string };

/** Zugang zum Host mit entschlüsseltem Passwort; null bei unlesbarem Passwort (APP_KEY gewechselt) */
export function hostAccess(
  host: Pick<DatabaseHost, "host" | "port" | "username" | "password">,
): DatabaseHostAccess | null {
  try {
    return {
      host: host.host,
      port: host.port,
      username: host.username,
      password: decryptSecret(host.password, env().APP_KEY),
    };
  } catch {
    return null;
  }
}

export function hostErrorKind(error: unknown): "unreachable" | "auth" | "permission" | "exists" | "other" {
  return error instanceof DatabaseHostError ? error.kind : "other";
}

const listInclude = {
  node: { select: { id: true, name: true } },
  _count: { select: { databases: true } },
} as const;

type HostWithCounts = Prisma.DatabaseHostGetPayload<{ include: typeof listInclude }>;

function toListItem(host: HostWithCounts): DatabaseHostListItem {
  return {
    id: host.id,
    name: host.name,
    host: host.host,
    port: host.port,
    username: host.username,
    maxDatabases: host.maxDatabases,
    node: host.node,
    databases: host._count.databases,
  };
}

export async function listDatabaseHosts(): Promise<DatabaseHostListItem[]> {
  const hosts = await db().databaseHost.findMany({ orderBy: { name: "asc" }, include: listInclude });
  return hosts.map(toListItem);
}

export async function getDatabaseHost(id: string): Promise<DatabaseHostDetails | null> {
  const host = await db().databaseHost.findUnique({ where: { id }, include: listInclude });
  return host ? { ...toListItem(host), hasPassword: host.password !== "" } : null;
}

async function logHostEvent(
  actor: CurrentSession,
  event: "admin:database-host.created" | "admin:database-host.updated" | "admin:database-host.deleted",
  host: { id: string; name: string },
): Promise<void> {
  const meta = await getRequestMeta();
  await logActivity({
    event,
    actorId: actor.user.id,
    ip: meta.ip,
    properties: { hostId: host.id, name: host.name },
  });
}

/**
 * Legt einen Host an oder ändert ihn. Gespeichert wird nur, was sich verbinden lässt und die nötigen
 * Rechte hat; ein leeres Passwort beim Bearbeiten behält das alte.
 */
export async function saveDatabaseHost(
  actor: CurrentSession,
  id: string | null,
  input: DatabaseHostInput,
): Promise<DatabaseHostResult<{ id: string; version: string }>> {
  const existing = id ? await db().databaseHost.findUnique({ where: { id } }) : null;
  if (id && !existing) {
    return { status: "error", error: "not_found" };
  }
  let password = input.password;
  if (password === "") {
    const previous = existing ? hostAccess(existing) : null;
    if (!previous) {
      return { status: "error", error: "password_required" };
    }
    password = previous.password;
  }
  if (input.nodeId && !(await db().node.findUnique({ where: { id: input.nodeId }, select: { id: true } }))) {
    return { status: "error", error: "node_not_found" };
  }
  const duplicate = await db().databaseHost.findFirst({
    where: { name: input.name, ...(id ? { id: { not: id } } : {}) },
    select: { id: true },
  });
  if (duplicate) {
    return { status: "error", error: "name_taken" };
  }

  let version: string;
  try {
    ({ version } = await testDatabaseHost({
      host: input.host,
      port: input.port,
      username: input.username,
      password,
    }));
  } catch (error) {
    const kind = hostErrorKind(error);
    return {
      status: "error",
      error: kind === "exists" ? "other" : kind,
      detail: error instanceof Error ? error.message.slice(0, 300) : undefined,
    };
  }

  const data = {
    name: input.name,
    host: input.host,
    port: input.port,
    username: input.username,
    password: encryptSecret(password, env().APP_KEY),
    maxDatabases: input.maxDatabases,
    nodeId: input.nodeId,
  };
  try {
    const host = existing
      ? await db().databaseHost.update({ where: { id: existing.id }, data })
      : await db().databaseHost.create({ data });
    await logHostEvent(actor, existing ? "admin:database-host.updated" : "admin:database-host.created", host);
    return { status: "ok", data: { id: host.id, version } };
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      return { status: "error", error: "name_taken" };
    }
    throw error;
  }
}

/** Löschen geht nur, solange keine Datenbank mehr auf dem Host liegt. */
export async function deleteDatabaseHost(actor: CurrentSession, id: string): Promise<DatabaseHostResult> {
  const host = await db().databaseHost.findUnique({ where: { id }, include: listInclude });
  if (!host) {
    return { status: "error", error: "not_found" };
  }
  if (host._count.databases > 0) {
    return { status: "error", error: "in_use" };
  }
  await db().databaseHost.delete({ where: { id: host.id } });
  await logHostEvent(actor, "admin:database-host.deleted", host);
  return { status: "ok", data: undefined };
}

/** Nodes zur Auswahl im Formular */
export async function databaseHostNodeOptions(): Promise<{ id: string; name: string }[]> {
  return db().node.findMany({ orderBy: { name: "asc" }, select: { id: true, name: true } });
}
