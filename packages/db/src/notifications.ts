import {
  isServerNotificationEvent,
  parseNotificationEvents,
  type NotificationData,
  type NotificationEvent,
} from "@gsp/shared";
import type { DatabaseClient } from "./client";

/** Mehr offene Zustellungen pro Ziel nimmt der Ausgang nicht an (z. B. wenn Discord länger ausfällt). */
export const NOTIFICATION_PENDING_LIMIT = 50;

type NotificationDb = Pick<DatabaseClient, "notificationTarget" | "notificationDelivery">;

export interface QueueNotificationInput {
  /** Server des Ereignisses; dessen eigene Ziele bekommen es zusätzlich zu den globalen */
  serverId?: string | null;
  data: NotificationData;
}

/**
 * Legt für jedes aktive Ziel, das das Ereignis abonniert hat, eine Zustellung an. Node-Ereignisse gehen nur
 * an globale Ziele. Gibt die Zahl der angelegten Zustellungen zurück.
 */
export async function queueNotification(
  db: NotificationDb,
  event: NotificationEvent,
  input: QueueNotificationInput,
): Promise<number> {
  const serverId = isServerNotificationEvent(event) ? (input.serverId ?? null) : null;
  const targets = await db.notificationTarget.findMany({
    where: { enabled: true, OR: [{ serverId: null }, ...(serverId ? [{ serverId }] : [])] },
    select: { id: true, events: true },
  });
  const subscribed = targets.filter((target) => parseNotificationEvents(target.events).includes(event));
  if (subscribed.length === 0) {
    return 0;
  }
  const pending = await db.notificationDelivery.groupBy({
    by: ["targetId"],
    where: { targetId: { in: subscribed.map((target) => target.id) }, status: "PENDING" },
    _count: { _all: true },
  });
  const full = new Set(
    pending.filter((entry) => entry._count._all >= NOTIFICATION_PENDING_LIMIT).map((entry) => entry.targetId),
  );
  const rows = subscribed
    .filter((target) => !full.has(target.id))
    .map((target) => ({ targetId: target.id, event, data: input.data }));
  if (rows.length === 0) {
    return 0;
  }
  const result = await db.notificationDelivery.createMany({ data: rows });
  return result.count;
}
