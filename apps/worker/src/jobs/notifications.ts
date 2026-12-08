import { queueNotification, type DatabaseClient } from "@gsp/db";
import {
  buildDiscordMessage,
  isNotificationEvent,
  localeSchema,
  notificationDataSchema,
  parseSettings,
} from "@gsp/shared";
import { decryptSecret, sendDiscordWebhook, type DiscordSendResult } from "@gsp/shared/server";

/** Höchstens so viele Zustellungen pro Durchlauf */
export const NOTIFICATION_BATCH_SIZE = 25;
/** So lange gilt eine Zustellung als beansprucht; danach darf ein anderer Durchlauf sie übernehmen */
export const NOTIFICATION_LOCK_MS = 2 * 60 * 1000;
/** Wartezeiten nach dem 1., 2., … fehlgeschlagenen Versuch; danach gilt die Zustellung als gescheitert */
export const NOTIFICATION_RETRY_DELAYS_MS = [
  30_000,
  2 * 60_000,
  10 * 60_000,
  30 * 60_000,
  60 * 60_000,
] as const;
export const NOTIFICATION_MAX_ATTEMPTS = NOTIFICATION_RETRY_DELAYS_MS.length + 1;
/** Eine Node gilt als nicht erreichbar, wenn sie so lange nicht geantwortet hat */
export const NODE_OFFLINE_AFTER_MS = 3 * 60 * 1000;

/** Wartezeit nach dem n-ten fehlgeschlagenen Versuch (ab 1) */
export function retryDelay(attempts: number): number {
  const delays: readonly number[] = NOTIFICATION_RETRY_DELAYS_MS;
  return delays[Math.min(Math.max(attempts, 1), delays.length) - 1] ?? 60 * 60 * 1000;
}

export interface DeliveryOptions {
  appUrl: string;
  now?: Date;
  send?: typeof sendDiscordWebhook;
}

export interface DeliveryResult {
  sent: number;
  retried: number;
  failed: number;
}

interface Claimed {
  id: string;
  targetId: string;
  event: string;
  data: unknown;
  attempts: number;
}

/** Beansprucht fällige Zustellungen. Bedingte Updates verhindern, dass zwei Worker dieselbe nehmen. */
async function claimDeliveries(db: DatabaseClient, now: Date): Promise<Claimed[]> {
  const due = {
    status: "PENDING" as const,
    nextAttemptAt: { lte: now },
    OR: [{ lockedUntil: null }, { lockedUntil: { lt: now } }],
  };
  const candidates = await db.notificationDelivery.findMany({
    where: due,
    orderBy: { createdAt: "asc" },
    take: NOTIFICATION_BATCH_SIZE,
    select: { id: true, targetId: true, event: true, data: true, attempts: true },
  });
  const claimed: Claimed[] = [];
  for (const candidate of candidates) {
    const result = await db.notificationDelivery.updateMany({
      where: { id: candidate.id, ...due },
      data: { lockedUntil: new Date(now.getTime() + NOTIFICATION_LOCK_MS) },
    });
    if (result.count === 1) {
      claimed.push(candidate);
    }
  }
  return claimed;
}

/**
 * Stellt fällige Benachrichtigungen zu. Pro Ziel nacheinander (Discord begrenzt pro Webhook), verschiedene
 * Ziele parallel. Fehler werden mit wachsendem Abstand wiederholt; ein gelöschter Webhook deaktiviert sein Ziel.
 */
export async function deliverNotifications(
  db: DatabaseClient,
  appKey: Buffer,
  options: DeliveryOptions,
): Promise<DeliveryResult> {
  const now = options.now ?? new Date();
  const send = options.send ?? sendDiscordWebhook;
  const claimed = await claimDeliveries(db, now);
  const result: DeliveryResult = { sent: 0, retried: 0, failed: 0 };
  if (claimed.length === 0) {
    return result;
  }
  const general = parseSettings(
    "general",
    (await db.setting.findUnique({ where: { key: "general" } }))?.value,
  );
  const targets = new Map(
    (
      await db.notificationTarget.findMany({
        where: { id: { in: [...new Set(claimed.map((entry) => entry.targetId))] } },
        select: { id: true, webhookUrl: true, locale: true, enabled: true },
      })
    ).map((target) => [target.id, target]),
  );
  const byTarget = new Map<string, Claimed[]>();
  for (const entry of claimed) {
    byTarget.set(entry.targetId, [...(byTarget.get(entry.targetId) ?? []), entry]);
  }

  const finish = async (entry: Claimed, outcome: "sent" | "failed", error: string | null) => {
    await db.notificationDelivery.update({
      where: { id: entry.id },
      data: {
        status: outcome === "sent" ? "SENT" : "FAILED",
        attempts: entry.attempts + 1,
        lockedUntil: null,
        error,
        ...(outcome === "sent" ? { sentAt: now } : {}),
      },
    });
    result[outcome] += 1;
  };

  await Promise.all(
    [...byTarget].map(async ([targetId, entries]) => {
      const target = targets.get(targetId);
      let webhookUrl: string | null = null;
      let setupError: string | null = null;
      if (!target || !target.enabled) {
        setupError = "Das Ziel ist deaktiviert.";
      } else {
        try {
          webhookUrl = decryptSecret(target.webhookUrl, appKey);
        } catch {
          setupError = "Die Webhook-Adresse lässt sich nicht entschlüsseln (APP_KEY geändert?).";
        }
      }
      const locale = localeSchema.safeParse(target?.locale).data ?? general.defaultLocale;

      for (const [index, entry] of entries.entries()) {
        if (setupError || !webhookUrl) {
          await finish(entry, "failed", setupError);
          continue;
        }
        const data = notificationDataSchema.safeParse(entry.data);
        if (!isNotificationEvent(entry.event) || !data.success) {
          await finish(entry, "failed", "Unbekanntes Ereignis oder ungültige Daten.");
          continue;
        }
        const payload = buildDiscordMessage(entry.event, data.data, {
          locale,
          appUrl: options.appUrl,
          panelName: general.panelName,
        });
        const outcome: DiscordSendResult = await send(webhookUrl, payload);
        if (outcome.ok) {
          await finish(entry, "sent", null);
          await db.notificationTarget.update({
            where: { id: targetId },
            data: { lastSentAt: now, lastError: null },
          });
          continue;
        }
        if (!outcome.retry) {
          await finish(entry, "failed", outcome.message);
          await db.notificationTarget.update({
            where: { id: targetId },
            data: { lastError: outcome.message, ...(outcome.gone ? { enabled: false } : {}) },
          });
          if (outcome.gone) {
            // Der Webhook existiert nicht mehr: alles Weitere für dieses Ziel ist zwecklos
            const rest = entries.slice(index + 1);
            for (const other of rest) {
              await finish(other, "failed", outcome.message);
            }
            await db.notificationDelivery.updateMany({
              where: { targetId, status: "PENDING" },
              data: { status: "FAILED", error: outcome.message, lockedUntil: null },
            });
            return;
          }
          continue;
        }
        const attempts = entry.attempts + 1;
        await db.notificationTarget.update({ where: { id: targetId }, data: { lastError: outcome.message } });
        if (attempts >= NOTIFICATION_MAX_ATTEMPTS) {
          await finish(entry, "failed", outcome.message);
          continue;
        }
        const delay = outcome.retryAfterMs ?? retryDelay(attempts);
        const nextAttemptAt = new Date(now.getTime() + delay);
        await db.notificationDelivery.update({
          where: { id: entry.id },
          data: { attempts, nextAttemptAt, lockedUntil: null, error: outcome.message },
        });
        result.retried += 1;
        // Rate-Limit oder Ausfall: die übrigen Nachrichten dieses Ziels warten mit, ohne Versuch zu zählen
        const rest = entries.slice(index + 1);
        if (rest.length > 0) {
          await db.notificationDelivery.updateMany({
            where: { id: { in: rest.map((other) => other.id) } },
            data: { nextAttemptAt, lockedUntil: null },
          });
        }
        return;
      }
    }),
  );
  return result;
}

export interface NodeAvailabilityResult {
  offline: number;
  online: number;
}

/**
 * Merkt sich, welche Nodes nicht erreichbar sind, und meldet Wechsel. Eine Node, die noch nie geantwortet
 * hat (frisch angelegt), gilt nicht als ausgefallen; Nodes im Wartungsmodus melden keine Wechsel.
 */
export async function updateNodeAvailability(
  db: DatabaseClient,
  results: readonly { nodeId: string; ok: boolean }[],
  now: Date = new Date(),
): Promise<NodeAvailabilityResult> {
  const reachable = results.filter((entry) => entry.ok).map((entry) => entry.nodeId);
  const unreachable = results.filter((entry) => !entry.ok).map((entry) => entry.nodeId);
  const outcome: NodeAvailabilityResult = { offline: 0, online: 0 };
  const cutoff = new Date(now.getTime() - NODE_OFFLINE_AFTER_MS);

  if (unreachable.length > 0) {
    const down = await db.node.findMany({
      where: { id: { in: unreachable }, offlineSince: null, lastSeenAt: { not: null, lt: cutoff } },
      select: { id: true, name: true, maintenance: true, lastSeenAt: true },
    });
    for (const node of down) {
      const since = node.lastSeenAt ?? now;
      const changed = await db.node.updateMany({
        where: { id: node.id, offlineSince: null },
        data: { offlineSince: since },
      });
      if (changed.count === 1) {
        outcome.offline += 1;
        if (!node.maintenance) {
          await queueNotification(db, "node.offline", {
            data: { node: { name: node.name }, at: since.toISOString() },
          });
        }
      }
    }
  }

  if (reachable.length > 0) {
    const back = await db.node.findMany({
      where: { id: { in: reachable }, offlineSince: { not: null } },
      select: { id: true, name: true, maintenance: true, offlineSince: true },
    });
    for (const node of back) {
      if (!node.offlineSince) {
        continue;
      }
      const changed = await db.node.updateMany({
        where: { id: node.id, offlineSince: node.offlineSince },
        data: { offlineSince: null },
      });
      if (changed.count === 1) {
        outcome.online += 1;
        if (!node.maintenance) {
          await queueNotification(db, "node.online", {
            data: {
              node: { name: node.name },
              downtime: Math.max(0, Math.round((now.getTime() - node.offlineSince.getTime()) / 1000)),
              at: now.toISOString(),
            },
          });
        }
      }
    }
  }
  return outcome;
}
