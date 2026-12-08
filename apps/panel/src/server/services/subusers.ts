import "server-only";
import { Prisma } from "@gsp/db";
import {
  mergeSubuserPermissions,
  removedServerPermissions,
  SERVER_PERMISSIONS,
  serverPermissionListSchema,
  type ServerPermission,
} from "@gsp/shared";
import { logActivity } from "../activity";
import type { ServerAccess } from "../auth/server-access";
import { db } from "../db";
import { getRequestMeta } from "../request";
import { revokeConsoleAccess } from "./console";

/** Höchstzahl der Sub-User pro Server */
export const SUBUSERS_PER_SERVER = 50;

export interface SubuserRow {
  id: string;
  userId: string;
  username: string;
  email: string;
  permissions: ServerPermission[];
  createdAt: Date;
}

/** Liest gespeicherte Rechte; unbekannte Einträge (ältere Versionen) fallen weg. */
function storedPermissions(value: unknown): ServerPermission[] {
  const list = Array.isArray(value)
    ? value.filter((entry) => (SERVER_PERMISSIONS as readonly unknown[]).includes(entry))
    : [];
  const parsed = serverPermissionListSchema.safeParse(list);
  return parsed.success ? parsed.data : [];
}

export async function listSubusers(serverId: string): Promise<SubuserRow[]> {
  const rows = await db().subuser.findMany({
    where: { serverId },
    orderBy: { createdAt: "asc" },
    include: { user: { select: { username: true, email: true } } },
  });
  return rows.map((row) => ({
    id: row.id,
    userId: row.userId,
    username: row.user.username,
    email: row.user.email,
    permissions: storedPermissions(row.permissions),
    createdAt: row.createdAt,
  }));
}

export async function getSubuser(serverId: string, id: string): Promise<SubuserRow | null> {
  const rows = await listSubusers(serverId);
  return rows.find((row) => row.id === id) ?? null;
}

export type SubuserError =
  "user_not_found" | "owner" | "self" | "exists" | "limit" | "no_permissions" | "not_found";

export type SubuserResult = { status: "ok"; id: string } | { status: "error"; error: SubuserError };

async function logSubuserEvent(
  access: ServerAccess,
  event: "server:subuser.created" | "server:subuser.updated" | "server:subuser.deleted",
  properties: Prisma.InputJsonObject,
): Promise<void> {
  const meta = await getRequestMeta();
  await logActivity({
    event,
    actorId: access.current.user.id,
    serverId: access.server.id,
    ip: meta.ip,
    properties,
  });
}

/**
 * Fügt einen vorhandenen Nutzer als Sub-User hinzu. Vergeben werden nur Rechte, die der Handelnde selbst
 * hat; der Besitzer und man selbst können nicht hinzugefügt werden.
 */
export async function addSubuser(
  access: ServerAccess,
  email: string,
  requested: readonly ServerPermission[],
): Promise<SubuserResult> {
  const permissions = mergeSubuserPermissions({ requested, existing: [], grantable: access.permissions });
  if (permissions.length === 0) {
    return { status: "error", error: "no_permissions" };
  }
  const user = await db().user.findUnique({ where: { email }, select: { id: true, email: true } });
  if (!user) {
    return { status: "error", error: "user_not_found" };
  }
  if (user.id === access.server.ownerId) {
    return { status: "error", error: "owner" };
  }
  if (user.id === access.current.user.id) {
    return { status: "error", error: "self" };
  }
  if ((await db().subuser.count({ where: { serverId: access.server.id } })) >= SUBUSERS_PER_SERVER) {
    return { status: "error", error: "limit" };
  }
  let id: string;
  try {
    const created = await db().subuser.create({
      data: { serverId: access.server.id, userId: user.id, permissions },
      select: { id: true },
    });
    id = created.id;
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      return { status: "error", error: "exists" };
    }
    throw error;
  }
  await logSubuserEvent(access, "server:subuser.created", {
    userId: user.id,
    email: user.email,
    permissions,
  });
  return { status: "ok", id };
}

/**
 * Ändert die Rechte eines Sub-Users. Wurde etwas entzogen, sperrt die Node seine Tokens: offene Konsolen und
 * SFTP-Verbindungen werden getrennt und mit den neuen Rechten neu aufgebaut.
 */
export async function updateSubuser(
  access: ServerAccess,
  id: string,
  requested: readonly ServerPermission[],
): Promise<SubuserResult> {
  const subuser = await getSubuser(access.server.id, id);
  if (!subuser) {
    return { status: "error", error: "not_found" };
  }
  if (subuser.userId === access.current.user.id) {
    return { status: "error", error: "self" };
  }
  const permissions = mergeSubuserPermissions({
    requested,
    existing: subuser.permissions,
    grantable: access.permissions,
  });
  if (permissions.length === 0) {
    return { status: "error", error: "no_permissions" };
  }
  await db().subuser.update({ where: { id: subuser.id }, data: { permissions } });
  const removed = removedServerPermissions(subuser.permissions, permissions);
  const added = removedServerPermissions(permissions, subuser.permissions);
  if (removed.length > 0) {
    await revokeConsoleAccess(access.server.id, [subuser.userId]);
  }
  if (removed.length > 0 || added.length > 0) {
    await logSubuserEvent(access, "server:subuser.updated", {
      userId: subuser.userId,
      email: subuser.email,
      added,
      removed,
    });
  }
  return { status: "ok", id: subuser.id };
}

/** Entfernt einen Sub-User und trennt seine offenen Verbindungen. Sich selbst entfernen geht immer. */
export async function removeSubuser(access: ServerAccess, id: string): Promise<SubuserResult> {
  const subuser = await getSubuser(access.server.id, id);
  if (!subuser) {
    return { status: "error", error: "not_found" };
  }
  await db().subuser.delete({ where: { id: subuser.id } });
  await revokeConsoleAccess(access.server.id, [subuser.userId]);
  await logSubuserEvent(access, "server:subuser.deleted", { userId: subuser.userId, email: subuser.email });
  return { status: "ok", id: subuser.id };
}
