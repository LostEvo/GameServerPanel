import { z } from "zod";

/**
 * Globale Admin-Rechte. Root-Admins haben alle Rechte, andere Admins bekommen sie über eine Admin-Rolle.
 */
export const ADMIN_PERMISSIONS = [
  "overview.read",
  "settings.manage",
  "users.read",
  "users.manage",
  "roles.manage",
  "locations.manage",
  "nodes.read",
  "nodes.manage",
  "eggs.read",
  "eggs.manage",
  "servers.read",
  "servers.create",
  "servers.manage",
  "database-hosts.manage",
  "backup-targets.manage",
  "notifications.manage",
  "activity.read",
  "import.run",
  "billing.manage",
  "system.update",
] as const;

export type AdminPermission = (typeof ADMIN_PERMISSIONS)[number];

const adminPermissionSet: ReadonlySet<string> = new Set(ADMIN_PERMISSIONS);

export function isAdminPermission(value: string): value is AdminPermission {
  return adminPermissionSet.has(value);
}

export const adminPermissionSchema = z.enum(ADMIN_PERMISSIONS);

export const adminPermissionListSchema = z
  .array(adminPermissionSchema)
  .transform((list) => Array.from(new Set(list)));

/** Lesen ist Voraussetzung für Verwalten. */
export const ADMIN_PERMISSION_IMPLIES: Partial<Record<AdminPermission, readonly AdminPermission[]>> = {
  "users.manage": ["users.read"],
  "roles.manage": ["users.read"],
  "nodes.manage": ["nodes.read"],
  "locations.manage": ["nodes.read"],
  "eggs.manage": ["eggs.read"],
  "servers.create": ["servers.read"],
  "servers.manage": ["servers.read"],
  "database-hosts.manage": ["nodes.read"],
  "import.run": ["servers.read", "users.read", "nodes.read", "eggs.read"],
  "system.update": ["nodes.read"],
};

export function withImpliedAdminPermissions(list: readonly AdminPermission[]): AdminPermission[] {
  const result = new Set<AdminPermission>(list);
  for (const permission of list) {
    for (const implied of ADMIN_PERMISSION_IMPLIES[permission] ?? []) {
      result.add(implied);
    }
  }
  return ADMIN_PERMISSIONS.filter((permission) => result.has(permission));
}
