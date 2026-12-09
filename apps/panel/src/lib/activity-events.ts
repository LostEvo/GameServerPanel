/** Ereignisnamen; Präfix = Bereich. Neue Ereignisse hier eintragen, damit Anzeige und Filter sie kennen. */
export const ACTIVITY_EVENTS = [
  "auth:login.success",
  "auth:login.failed",
  "auth:login.discord",
  "auth:logout",
  "auth:2fa.challenge.failed",
  "auth:register",
  "auth:password.reset.requested",
  "auth:password.reset",
  "auth:email.verified",
  "account:password.changed",
  "account:email.changed",
  "account:profile.updated",
  "account:2fa.enabled",
  "account:2fa.disabled",
  "account:2fa.recovery.regenerated",
  "account:2fa.recovery.used",
  "account:discord.linked",
  "account:discord.unlinked",
  "account:sessions.revoked",
  "account:ssh-key.created",
  "account:ssh-key.deleted",
  "account:api-key.created",
  "account:api-key.deleted",
  "admin:user.created",
  "admin:user.updated",
  "admin:user.deleted",
  "admin:user.2fa.reset",
  "admin:user.sessions.revoked",
  "admin:user.reset-link",
  "admin:role.created",
  "admin:role.updated",
  "admin:role.deleted",
  "admin:invite.created",
  "admin:invite.revoked",
  "admin:settings.updated",
  "admin:location.created",
  "admin:location.updated",
  "admin:location.deleted",
  "admin:node.created",
  "admin:node.updated",
  "admin:node.deleted",
  "admin:node.token.reset",
  "admin:node.install-command",
  "admin:node.installed",
  "admin:allocations.created",
  "admin:allocations.deleted",
  "admin:allocation.updated",
  "admin:nest.created",
  "admin:nest.updated",
  "admin:nest.deleted",
  "admin:egg.created",
  "admin:egg.updated",
  "admin:egg.deleted",
  "admin:server.created",
  "admin:server.updated",
  "admin:server.deleted",
  "admin:server.reinstalled",
  "admin:server.suspended",
  "admin:server.unsuspended",
  "admin:server.import.started",
  "admin:server.import.ready",
  "admin:server.transfer.started",
  "admin:server.transfer.cancelled",
  "admin:import.read",
  "admin:import.applied",
  "admin:import.completed",
  "admin:import.discarded",
  "admin:backup-target.created",
  "admin:backup-target.updated",
  "admin:backup-target.deleted",
  "admin:backup-target.connected",
  "server:power.start",
  "server:power.stop",
  "server:power.restart",
  "server:power.kill",
  "server:console.command",
  "server:startup.updated",
  "server:reinstall",
  "server:install.completed",
  "server:install.failed",
  "server:file.write",
  "server:file.create-directory",
  "server:file.rename",
  "server:file.copy",
  "server:file.delete",
  "server:file.chmod",
  "server:file.compress",
  "server:file.decompress",
  "server:file.pull",
  "server:file.sftp-import",
  // vom Daemon gemeldet
  "server:file.upload",
  "server:file.download",
  "server:sftp.write",
  "server:sftp.rename",
  "server:sftp.delete",
  "server:sftp.create-directory",
  "server:subuser.created",
  "server:subuser.updated",
  "server:subuser.deleted",
  "server:backup.created",
  "server:backup.completed",
  "server:backup.failed",
  "server:backup.deleted",
  "server:backup.locked",
  "server:backup.unlocked",
  "server:backup.restore",
  "server:backup.restored",
  "server:backup.restore.failed",
  // vom Daemon gemeldet
  "server:backup.download",
  "server:schedule.created",
  "server:schedule.updated",
  "server:schedule.deleted",
  "server:schedule.triggered",
  // vom Worker gemeldet
  "server:schedule.failed",
  "server:schedule.task.created",
  "server:schedule.task.updated",
  "server:schedule.task.deleted",
  "server:transfer.completed",
  "server:transfer.failed",
  "server:database.created",
  "server:database.password.rotated",
  "server:database.deleted",
  "admin:database-host.created",
  "admin:database-host.updated",
  "admin:database-host.deleted",
  // vom Daemon gemeldet
  "server:crashed",
  "server:notification.created",
  "server:notification.updated",
  "server:notification.deleted",
  "server:notification.tested",
  "server:github.created",
  "server:github.updated",
  "server:github.deleted",
  // vom Daemon gemeldet
  "server:github.synced",
  "server:github.failed",
  "admin:notification.created",
  "admin:notification.updated",
  "admin:notification.deleted",
  "admin:notification.tested",
  "admin:update.panel",
  "admin:update.node",
  "admin:update.auto",
] as const;

export type ActivityEvent = (typeof ACTIVITY_EVENTS)[number];

/** Ereignis-Präfixe je Filtergruppe; die Gruppen gelten pro Ansicht (Server, Konto, Admin). */
export const ACTIVITY_GROUPS = {
  server: {
    control: ["server:power.", "server:console.", "server:crashed"],
    files: ["server:file."],
    sftp: ["server:sftp."],
    manage: [
      "server:startup.",
      "server:reinstall",
      "server:install.",
      "server:transfer.",
      "server:notification.",
      "server:github.",
      "admin:server.",
    ],
    users: ["server:subuser."],
    backups: ["server:backup."],
    schedules: ["server:schedule."],
    databases: ["server:database."],
  },
  account: {
    auth: ["auth:"],
    account: ["account:"],
  },
  admin: {
    auth: ["auth:"],
    account: ["account:"],
    admin: ["admin:"],
    server: ["server:"],
  },
} as const satisfies Record<string, Record<string, readonly string[]>>;

export type ActivityView = keyof typeof ACTIVITY_GROUPS;
export type ActivityGroup<V extends ActivityView> = keyof (typeof ACTIVITY_GROUPS)[V] & string;

export function activityGroups<V extends ActivityView>(view: V): ActivityGroup<V>[] {
  return Object.keys(ACTIVITY_GROUPS[view]) as ActivityGroup<V>[];
}

/** Liest eine Gruppe aus einem Suchparameter; unbekannte Werte heißen „alle“. */
export function parseActivityGroup<V extends ActivityView>(
  view: V,
  value: string | undefined,
): ActivityGroup<V> | null {
  return activityGroups(view).find((group) => group === value) ?? null;
}

export function activityGroupPrefixes(view: ActivityView, group: string): readonly string[] {
  const groups: Partial<Record<string, readonly string[]>> = ACTIVITY_GROUPS[view];
  return groups[group] ?? [];
}

/** Schlüssel unter "activity.events" in messages/*.json; Punkte und Doppelpunkte würden next-intl verschachteln. */
export function activityMessageKey(event: ActivityEvent): string {
  return event.replace(/[:.]/g, "_");
}

/**
 * Platzhalter, die der Text eines Ereignisses benutzt. "user" und "node" ergänzt der Service aus userId bzw.
 * nodeId, alle anderen kommen direkt aus den gespeicherten Eigenschaften.
 */
export const ACTIVITY_PARAMS: Partial<Record<ActivityEvent, readonly string[]>> = {
  "account:email.changed": ["from", "to"],
  "account:sessions.revoked": ["count"],
  "account:ssh-key.created": ["name"],
  "account:ssh-key.deleted": ["name"],
  "account:api-key.created": ["name"],
  "account:api-key.deleted": ["name"],
  "admin:user.created": ["username"],
  "admin:user.updated": ["user"],
  "admin:user.deleted": ["username"],
  "admin:user.2fa.reset": ["user"],
  "admin:user.sessions.revoked": ["user", "count"],
  "admin:user.reset-link": ["user"],
  "admin:role.created": ["name"],
  "admin:role.updated": ["name"],
  "admin:role.deleted": ["name"],
  "admin:settings.updated": ["section"],
  "admin:location.created": ["short"],
  "admin:location.updated": ["short"],
  "admin:location.deleted": ["short"],
  "admin:node.created": ["name"],
  "admin:node.updated": ["name"],
  "admin:node.deleted": ["name"],
  "admin:node.token.reset": ["node"],
  "admin:node.install-command": ["node"],
  "admin:node.installed": ["node"],
  "admin:allocations.created": ["created", "node"],
  "admin:allocations.deleted": ["deleted", "node"],
  "admin:allocation.updated": ["node"],
  "admin:nest.created": ["name"],
  "admin:nest.updated": ["name"],
  "admin:nest.deleted": ["name"],
  "admin:egg.created": ["name"],
  "admin:egg.updated": ["name"],
  "admin:egg.deleted": ["name"],
  "admin:server.created": ["name"],
  "admin:server.updated": ["section"],
  "admin:server.deleted": ["name"],
  "admin:server.import.started": ["direction"],
  "admin:server.transfer.started": ["from", "to"],
  "admin:server.transfer.cancelled": ["to"],
  "server:transfer.completed": ["from", "to"],
  "server:transfer.failed": ["to", "error"],
  "admin:import.read": ["panel", "servers"],
  "admin:import.applied": ["servers"],
  "admin:import.completed": ["servers"],
  "server:console.command": ["command"],
  "server:install.completed": ["reinstall"],
  "server:install.failed": ["reinstall"],
  "server:file.write": ["path"],
  "server:file.create-directory": ["path"],
  "server:file.rename": ["count"],
  "server:file.copy": ["from", "to"],
  "server:file.delete": ["count"],
  "server:file.chmod": ["count", "mode"],
  "server:file.compress": ["directory"],
  "server:file.decompress": ["path", "destination"],
  "server:file.pull": ["url"],
  "server:file.sftp-import": ["source", "directory"],
  "server:file.upload": ["path"],
  "server:file.download": ["path"],
  "server:sftp.write": ["path"],
  "server:sftp.rename": ["from", "to"],
  "server:sftp.delete": ["path"],
  "server:sftp.create-directory": ["path"],
  "server:subuser.created": ["email"],
  "server:subuser.updated": ["email"],
  "server:subuser.deleted": ["email"],
  "server:backup.created": ["name"],
  "server:backup.completed": ["name"],
  "server:backup.failed": ["name"],
  "server:backup.deleted": ["name"],
  "server:backup.locked": ["name"],
  "server:backup.unlocked": ["name"],
  "server:backup.restore": ["name"],
  "server:backup.restored": ["name"],
  "server:backup.restore.failed": ["name"],
  "server:backup.download": ["name"],
  "server:schedule.created": ["name"],
  "server:schedule.updated": ["name"],
  "server:schedule.deleted": ["name"],
  "server:schedule.triggered": ["name"],
  "server:schedule.failed": ["name", "error"],
  "server:schedule.task.created": ["name"],
  "server:schedule.task.updated": ["name"],
  "server:schedule.task.deleted": ["name"],
  "server:database.created": ["name"],
  "server:database.password.rotated": ["name"],
  "server:database.deleted": ["name"],
  "admin:database-host.created": ["name"],
  "admin:database-host.updated": ["name"],
  "admin:database-host.deleted": ["name"],
  "admin:backup-target.created": ["name"],
  "admin:backup-target.updated": ["name"],
  "admin:backup-target.deleted": ["name"],
  "admin:backup-target.connected": ["name"],
  "server:crashed": ["code", "crashes"],
  "server:notification.created": ["name"],
  "server:notification.updated": ["name"],
  "server:notification.deleted": ["name"],
  "server:notification.tested": ["name"],
  "server:github.created": ["repository", "path"],
  "server:github.updated": ["repository", "path"],
  "server:github.deleted": ["repository", "path"],
  "server:github.synced": ["repository", "commit"],
  "server:github.failed": ["repository", "error"],
  "admin:notification.created": ["name"],
  "admin:notification.updated": ["name"],
  "admin:notification.deleted": ["name"],
  "admin:notification.tested": ["name"],
  "admin:update.panel": ["from", "to"],
  "admin:update.node": ["name", "from", "to"],
  "admin:update.auto": ["state"],
};

/** Platzhalter, die als Zahl formatiert werden (Plural). */
const NUMERIC_PARAMS = new Set(["count", "created", "deleted", "servers", "crashes"]);

/** Höchstlänge eines eingesetzten Werts; Befehle und URLs können lang sein. */
export const ACTIVITY_VALUE_MAX_LENGTH = 200;

function shorten(value: string): string {
  return value.length > ACTIVITY_VALUE_MAX_LENGTH
    ? `${value.slice(0, ACTIVITY_VALUE_MAX_LENGTH - 1)}…`
    : value;
}

/**
 * Werte für den Text eines Eintrags. Fehlende oder ungültige Eigenschaften (alte Einträge, andere
 * Versionen) werden zu "" bzw. 0, damit die Anzeige nie an einem Eintrag scheitert.
 */
export function activityValues(
  event: ActivityEvent,
  properties: Readonly<Record<string, unknown>>,
  extra: Readonly<Record<string, string>> = {},
): Record<string, string | number> {
  const values: Record<string, string | number> = {};
  for (const key of ACTIVITY_PARAMS[event] ?? []) {
    const raw = key in extra ? extra[key] : properties[key];
    if (NUMERIC_PARAMS.has(key)) {
      const number = typeof raw === "number" ? raw : Number(raw);
      values[key] = Number.isFinite(number) ? number : 0;
    } else if (typeof raw === "string") {
      values[key] = shorten(raw);
    } else if (typeof raw === "number" || typeof raw === "boolean") {
      values[key] = String(raw);
    } else {
      values[key] = "";
    }
  }
  return values;
}

/** Eigenschaften für die aufklappbaren Details: nur einfache Werte und Listen, interne IDs ausgeblendet. */
export function activityDetails(
  properties: Readonly<Record<string, unknown>>,
): { key: string; value: string }[] {
  const details: { key: string; value: string }[] = [];
  for (const [key, raw] of Object.entries(properties)) {
    if (key.endsWith("Id") || key === "uuid") {
      continue;
    }
    if (Array.isArray(raw)) {
      const items = raw.filter(
        (item): item is string | number => typeof item === "string" || typeof item === "number",
      );
      if (items.length > 0) {
        details.push({ key, value: items.join("\n") });
      }
    } else if (typeof raw === "string" && raw !== "") {
      details.push({ key, value: raw });
    } else if (typeof raw === "number" || typeof raw === "boolean") {
      details.push({ key, value: String(raw) });
    }
  }
  return details;
}
