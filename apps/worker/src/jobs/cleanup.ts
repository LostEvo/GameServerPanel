import type { DatabaseClient } from "@gsp/db";
import { parseSettings } from "@gsp/shared";

export interface CleanupResult {
  sessions: number;
  userTokens: number;
  invites: number;
  activities: number;
  notifications: number;
}

/** Einmal-Tokens bleiben nach Ablauf bzw. Nutzung noch einen Tag sichtbar (Fehlersuche), dann werden sie gelöscht. */
export const TOKEN_GRACE_MS = 24 * 60 * 60 * 1000;

const DAY_MS = 24 * 60 * 60 * 1000;

/** Zugestellte und gescheiterte Benachrichtigungen bleiben so lange zur Fehlersuche erhalten */
export const NOTIFICATION_RETENTION_MS = 14 * DAY_MS;

/**
 * Entfernt abgelaufene Sessions, verbrauchte oder abgelaufene Einmal-Tokens und Einladungen
 * sowie Activity-Einträge, die älter als die eingestellte Aufbewahrung sind, und alte Benachrichtigungen.
 */
export async function runCleanup(db: DatabaseClient, now: Date = new Date()): Promise<CleanupResult> {
  const graceCutoff = new Date(now.getTime() - TOKEN_GRACE_MS);

  const serverDefaults = parseSettings(
    "serverDefaults",
    (await db.setting.findUnique({ where: { key: "serverDefaults" } }))?.value,
  );
  const activityCutoff = new Date(now.getTime() - serverDefaults.activityRetentionDays * DAY_MS);

  const notificationCutoff = new Date(now.getTime() - NOTIFICATION_RETENTION_MS);

  const [sessions, userTokens, invites, activities, notifications] = await Promise.all([
    db.session.deleteMany({ where: { expiresAt: { lt: now } } }),
    db.userToken.deleteMany({
      where: { OR: [{ expiresAt: { lt: graceCutoff } }, { usedAt: { lt: graceCutoff } }] },
    }),
    db.invite.deleteMany({ where: { usedAt: null, expiresAt: { lt: graceCutoff } } }),
    db.activityLog.deleteMany({ where: { createdAt: { lt: activityCutoff } } }),
    db.notificationDelivery.deleteMany({
      where: { createdAt: { lt: notificationCutoff }, status: { in: ["SENT", "FAILED"] } },
    }),
  ]);

  return {
    sessions: sessions.count,
    userTokens: userTokens.count,
    invites: invites.count,
    activities: activities.count,
    notifications: notifications.count,
  };
}
