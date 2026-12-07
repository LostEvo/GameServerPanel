import "server-only";
import type { Prisma } from "@gsp/db";
import type { ActivityEvent } from "@/lib/activity-events";
import { db } from "./db";

export { ACTIVITY_EVENTS, type ActivityEvent } from "@/lib/activity-events";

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
