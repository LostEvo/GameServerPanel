import "server-only";
import type { Prisma } from "@gsp/db";
import { db } from "./db";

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
  // vom Daemon gemeldet
  "server:file.upload",
  "server:file.download",
  "server:sftp.write",
  "server:sftp.rename",
  "server:sftp.delete",
  "server:sftp.create-directory",
] as const;

export type ActivityEvent = (typeof ACTIVITY_EVENTS)[number];

export interface ActivityInput {
  event: ActivityEvent;
  actorId?: string | null;
  serverId?: string | null;
  ip?: string | null;
  properties?: Prisma.InputJsonObject;
}

/** Schreibt einen Activity-Eintrag. Fehler werden protokolliert, aber nie an den Nutzer weitergereicht. */
export async function logActivity(input: ActivityInput): Promise<void> {
  try {
    await db().activityLog.create({
      data: {
        event: input.event,
        actorId: input.actorId ?? null,
        serverId: input.serverId ?? null,
        ip: input.ip ?? null,
        properties: input.properties ?? {},
      },
    });
  } catch (error) {
    console.error("Activity-Eintrag fehlgeschlagen", input.event, error);
  }
}
