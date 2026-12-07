import "server-only";
import { notFound } from "next/navigation";
import {
  hasPermission,
  SERVER_PERMISSIONS,
  serverPermissionListSchema,
  withImpliedServerPermissions,
  type AdminPermission,
  type ServerPermission,
} from "@gsp/shared";
import { db } from "../db";
import { requireUser } from "./guards";
import type { CurrentSession } from "./session";

/** Server-Rechte für Admins mit servers.read: nur lesen. */
const ADMIN_READ_PERMISSIONS: readonly ServerPermission[] = SERVER_PERMISSIONS.filter(
  (permission) => permission.endsWith(".read") || permission === "control.console.read",
);

export interface ServerAccess {
  current: CurrentSession;
  server: { id: string; uuid: string; shortId: string; name: string; ownerId: string };
  /** "owner", "admin" (Admin-Recht servers.manage) oder "subuser" */
  role: "owner" | "admin" | "subuser";
  permissions: ServerPermission[];
}

/** Rechte eines Nutzers auf einem Server; null, wenn er keinen Zugriff hat. */
export async function resolveServerAccess(
  current: CurrentSession,
  shortId: string,
): Promise<ServerAccess | null> {
  if (!/^[0-9a-f]{8}$/.test(shortId)) {
    return null;
  }
  const server = await db().server.findUnique({
    where: { shortId },
    select: {
      id: true,
      uuid: true,
      shortId: true,
      name: true,
      ownerId: true,
      subusers: { where: { userId: current.user.id }, select: { permissions: true } },
    },
  });
  if (!server) {
    return null;
  }
  const { subusers, ...base } = server;
  const resolved = serverPermissionsFor({
    userId: current.user.id,
    adminPermissions: current.adminPermissions,
    ownerId: server.ownerId,
    subuserPermissions: subusers[0] ? subusers[0].permissions : null,
  });
  return resolved ? { current, server: base, ...resolved } : null;
}

/**
 * Rolle und Rechte eines Nutzers auf einem Server (für Sitzungen und den SFTP-Login gleich). Owner und Admins
 * mit servers.manage haben alle Rechte, Admins mit servers.read nur Leserechte, Sub-User ihre gespeicherten.
 */
export function serverPermissionsFor(input: {
  userId: string;
  adminPermissions: readonly AdminPermission[];
  ownerId: string;
  /** null: kein Sub-User */
  subuserPermissions: unknown;
}): Pick<ServerAccess, "role" | "permissions"> | null {
  if (input.ownerId === input.userId) {
    return { role: "owner", permissions: [...SERVER_PERMISSIONS] };
  }
  if (hasPermission(input.adminPermissions, "servers.manage")) {
    return { role: "admin", permissions: [...SERVER_PERMISSIONS] };
  }
  if (input.subuserPermissions === null) {
    // Admins mit Leserecht sehen jeden Server, können aber nichts auslösen
    return hasPermission(input.adminPermissions, "servers.read")
      ? { role: "admin", permissions: [...ADMIN_READ_PERMISSIONS] }
      : null;
  }
  const stored = input.subuserPermissions;
  const parsed = serverPermissionListSchema.safeParse(
    Array.isArray(stored)
      ? stored.filter((entry) => (SERVER_PERMISSIONS as readonly unknown[]).includes(entry))
      : [],
  );
  return { role: "subuser", permissions: withImpliedServerPermissions(parsed.success ? parsed.data : []) };
}

/** Für Seiten: ohne Zugriff 404 (auch fremde Server bleiben unsichtbar). */
export async function requireServerAccess(shortId: string): Promise<ServerAccess> {
  const current = await requireUser();
  const access = await resolveServerAccess(current, shortId);
  if (!access) {
    notFound();
  }
  return access;
}

export function canServer(access: Pick<ServerAccess, "permissions">, permission: ServerPermission): boolean {
  return access.permissions.includes(permission);
}

/** Server, die der Nutzer sieht: eigene und solche, auf die er als Sub-User Zugriff hat. */
export async function listUserServers(userId: string) {
  return db().server.findMany({
    where: { OR: [{ ownerId: userId }, { subusers: { some: { userId } } }] },
    orderBy: { name: "asc" },
    include: {
      allocation: { select: { ip: true, ipAlias: true, port: true } },
      egg: { select: { name: true } },
      node: { select: { name: true } },
    },
  });
}
