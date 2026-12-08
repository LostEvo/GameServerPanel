import type { ServerPermission } from "@gsp/shared";

/** Schlüssel unter "servers.users.items" in messages/*.json; Punkte würden next-intl verschachteln. */
export function permissionMessageKey(permission: ServerPermission): string {
  return permission.replace(/\./g, "_");
}
