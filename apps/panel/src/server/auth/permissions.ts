import {
  ADMIN_PERMISSIONS,
  adminPermissionListSchema,
  withImpliedAdminPermissions,
  type AdminPermission,
} from "@gsp/shared";

/** Liest die Rechte einer Admin-Rolle aus der Datenbank; unbekannte Einträge werden verworfen. */
export function parseRolePermissions(stored: unknown): AdminPermission[] {
  const list = Array.isArray(stored)
    ? stored.filter((entry): entry is string => typeof entry === "string")
    : [];
  const result = adminPermissionListSchema.safeParse(
    list.filter((entry) => (ADMIN_PERMISSIONS as readonly string[]).includes(entry)),
  );
  return result.success ? result.data : [];
}

/** Wirksame Admin-Rechte: Root-Admins haben alle, sonst die Rechte der Rolle inklusive Leserechten. */
export function resolveAdminPermissions(user: {
  rootAdmin: boolean;
  adminRole: { permissions: unknown } | null;
}): AdminPermission[] {
  if (user.rootAdmin) {
    return [...ADMIN_PERMISSIONS];
  }
  if (!user.adminRole) {
    return [];
  }
  return withImpliedAdminPermissions(parseRolePermissions(user.adminRole.permissions));
}
