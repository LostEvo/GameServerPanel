import { z } from "zod";

/**
 * Rechte, die ein Sub-User auf einem einzelnen Server haben kann.
 * Der Owner eines Servers hat implizit alle Rechte.
 * Schreibweise: "<gruppe>.<aktion>", z. B. "control.start" oder "file.read-content".
 */
export const SERVER_PERMISSION_GROUPS = {
  control: ["console.read", "console.write", "start", "stop", "restart", "kill"],
  user: ["create", "read", "update", "delete"],
  file: ["read", "read-content", "create", "update", "delete", "archive", "sftp"],
  backup: ["create", "read", "delete", "download", "restore"],
  allocation: ["read", "create", "update", "delete"],
  startup: ["read", "update", "docker-image"],
  database: ["create", "read", "update", "delete", "view-password"],
  schedule: ["create", "read", "update", "delete"],
  notification: ["create", "read", "update", "delete"],
  github: ["create", "read", "update", "delete"],
  settings: ["rename", "reinstall"],
  activity: ["read"],
  logs: ["read", "download"],
} as const;

type Groups = typeof SERVER_PERMISSION_GROUPS;

export type ServerPermissionGroup = keyof Groups;

export type ServerPermission = {
  [G in ServerPermissionGroup]: `${G}.${Groups[G][number]}`;
}[ServerPermissionGroup];

export const SERVER_PERMISSION_GROUP_NAMES = Object.keys(SERVER_PERMISSION_GROUPS) as ServerPermissionGroup[];

export const SERVER_PERMISSIONS: readonly ServerPermission[] = SERVER_PERMISSION_GROUP_NAMES.flatMap(
  (group) => SERVER_PERMISSION_GROUPS[group].map((action) => `${group}.${action}` as ServerPermission),
);

const serverPermissionSet: ReadonlySet<string> = new Set(SERVER_PERMISSIONS);

export function isServerPermission(value: string): value is ServerPermission {
  return serverPermissionSet.has(value);
}

export const serverPermissionSchema = z.enum(SERVER_PERMISSIONS as [ServerPermission, ...ServerPermission[]]);

/** Liste von Rechten, ohne Duplikate, für Sub-User und Daemon-Tokens. */
export const serverPermissionListSchema = z
  .array(serverPermissionSchema)
  .transform((list) => Array.from(new Set(list)));

/**
 * Rechte, die zusätzlich mindestens vorhanden sein müssen, damit ein Recht sinnvoll nutzbar ist.
 * Beispiel: Dateien bearbeiten ergibt ohne Lesen keinen Sinn.
 */
export const SERVER_PERMISSION_IMPLIES: Partial<Record<ServerPermission, readonly ServerPermission[]>> = {
  "control.console.write": ["control.console.read"],
  "file.read-content": ["file.read"],
  "file.create": ["file.read"],
  "file.update": ["file.read", "file.read-content"],
  "file.delete": ["file.read"],
  "file.archive": ["file.read"],
  "backup.create": ["backup.read"],
  "backup.delete": ["backup.read"],
  "backup.download": ["backup.read"],
  "backup.restore": ["backup.read"],
  "allocation.create": ["allocation.read"],
  "allocation.update": ["allocation.read"],
  "allocation.delete": ["allocation.read"],
  "startup.update": ["startup.read"],
  "startup.docker-image": ["startup.read"],
  "database.create": ["database.read"],
  "database.update": ["database.read"],
  "database.delete": ["database.read"],
  "database.view-password": ["database.read"],
  "schedule.create": ["schedule.read"],
  "schedule.update": ["schedule.read"],
  "schedule.delete": ["schedule.read"],
  "notification.create": ["notification.read"],
  "notification.update": ["notification.read"],
  "notification.delete": ["notification.read"],
  "github.create": ["github.read"],
  "github.update": ["github.read"],
  "github.delete": ["github.read"],
  "user.create": ["user.read"],
  "user.update": ["user.read"],
  "user.delete": ["user.read"],
  "logs.download": ["logs.read"],
};

/** Ergänzt eine Rechteliste um alle implizit benötigten Rechte. */
export function withImpliedServerPermissions(list: readonly ServerPermission[]): ServerPermission[] {
  const result = new Set<ServerPermission>(list);
  let changed = true;
  while (changed) {
    changed = false;
    for (const permission of Array.from(result)) {
      for (const implied of SERVER_PERMISSION_IMPLIES[permission] ?? []) {
        if (!result.has(implied)) {
          result.add(implied);
          changed = true;
        }
      }
    }
  }
  return SERVER_PERMISSIONS.filter((permission) => result.has(permission));
}

/**
 * Rechte, die ein Sub-User nach einer Änderung hat. Wer ändert, kann nur Rechte vergeben oder entziehen, die er
 * selbst hat; alle anderen bisherigen Rechte bleiben unverändert. Implizit benötigte Rechte werden ergänzt.
 */
export function mergeSubuserPermissions(input: {
  requested: readonly ServerPermission[];
  existing: readonly ServerPermission[];
  grantable: readonly ServerPermission[];
}): ServerPermission[] {
  const grantable = new Set(input.grantable);
  return withImpliedServerPermissions([
    ...input.requested.filter((permission) => grantable.has(permission)),
    ...input.existing.filter((permission) => !grantable.has(permission)),
  ]);
}

/** Rechte, die in next fehlen, aber in previous vorhanden waren. */
export function removedServerPermissions(
  previous: readonly ServerPermission[],
  next: readonly ServerPermission[],
): ServerPermission[] {
  const kept = new Set(next);
  return previous.filter((permission) => !kept.has(permission));
}
