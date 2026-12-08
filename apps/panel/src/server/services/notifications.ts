import "server-only";
import { queueNotification } from "@gsp/db";
import {
  buildDiscordMessage,
  localeSchema,
  maskDiscordWebhook,
  NOTIFICATION_TARGETS_GLOBAL,
  NOTIFICATION_TARGETS_PER_SERVER,
  parseDiscordWebhookUrl,
  parseNotificationEvents,
  type NotificationData,
  type NotificationEvent,
  type NotificationTargetInput,
} from "@gsp/shared";
import { decryptSecret, encryptSecret, sendDiscordWebhook } from "@gsp/shared/server";
import { logActivity, type ActivityEvent } from "../activity";
import type { CurrentSession } from "../auth/session";
import { db } from "../db";
import { env } from "../env";
import { getRequestMeta } from "../request";
import { getSettings } from "../settings";

/**
 * Reiht eine Benachrichtigung in den Ausgang ein; der Worker stellt sie zu. Fehler landen nur im Log:
 * eine Benachrichtigung darf nie die eigentliche Aktion scheitern lassen.
 */
export async function notify(
  event: NotificationEvent,
  input: { serverId?: string | null; data: Omit<NotificationData, "at"> & { at?: string } },
): Promise<void> {
  try {
    await queueNotification(db(), event, {
      serverId: input.serverId ?? null,
      data: { ...input.data, at: input.data.at ?? new Date().toISOString() },
    });
  } catch (error) {
    console.error("Benachrichtigung nicht eingereiht", event, error);
  }
}

/** Gibt an, wem ein Ziel gehört: global (Admin) oder einem Server */
export type NotificationScope = { kind: "global" } | { kind: "server"; serverId: string };

export interface NotificationTargetView {
  id: string;
  name: string;
  /** Adresse ohne Token */
  webhook: string;
  events: NotificationEvent[];
  locale: "de" | "en";
  enabled: boolean;
  lastError: string | null;
  lastSentAt: Date | null;
  createdAt: Date;
  /** Noch nicht zugestellte Nachrichten */
  pending: number;
}

export type NotificationError = "not_found" | "limit" | "webhook_required" | "unreadable";

export type NotificationResult<T = undefined> =
  { status: "ok"; data: T } | { status: "error"; error: NotificationError; detail?: string };

function scopeWhere(scope: NotificationScope) {
  return { serverId: scope.kind === "server" ? scope.serverId : null };
}

function maskStored(encrypted: string): string {
  try {
    const webhook = parseDiscordWebhookUrl(decryptSecret(encrypted, env().APP_KEY));
    return webhook ? maskDiscordWebhook(webhook) : "—";
  } catch {
    return "—";
  }
}

export async function listNotificationTargets(scope: NotificationScope): Promise<NotificationTargetView[]> {
  const targets = await db().notificationTarget.findMany({
    where: scopeWhere(scope),
    orderBy: { createdAt: "asc" },
    include: { _count: { select: { deliveries: { where: { status: "PENDING" } } } } },
  });
  return targets.map((target) => ({
    id: target.id,
    name: target.name,
    webhook: maskStored(target.webhookUrl),
    events: parseNotificationEvents(target.events),
    locale: localeSchema.safeParse(target.locale).data ?? "de",
    enabled: target.enabled,
    lastError: target.lastError,
    lastSentAt: target.lastSentAt,
    createdAt: target.createdAt,
    pending: target._count.deliveries,
  }));
}

export async function getNotificationTarget(
  scope: NotificationScope,
  id: string,
): Promise<NotificationTargetView | null> {
  return (await listNotificationTargets(scope)).find((target) => target.id === id) ?? null;
}

async function logTargetEvent(
  actor: CurrentSession,
  scope: NotificationScope,
  action: "created" | "updated" | "deleted" | "tested",
  target: { id: string; name: string },
): Promise<void> {
  const meta = await getRequestMeta();
  const event: ActivityEvent =
    scope.kind === "global" ? `admin:notification.${action}` : `server:notification.${action}`;
  await logActivity({
    event,
    actorId: actor.user.id,
    serverId: scope.kind === "server" ? scope.serverId : null,
    ip: meta.ip,
    properties: { targetId: target.id, name: target.name },
  });
}

/** Legt ein Ziel an oder ändert es; eine leere Adresse beim Bearbeiten behält die bisherige. */
export async function saveNotificationTarget(
  actor: CurrentSession,
  scope: NotificationScope,
  id: string | null,
  input: NotificationTargetInput,
): Promise<NotificationResult<{ id: string }>> {
  const where = scopeWhere(scope);
  const existing = id ? await db().notificationTarget.findFirst({ where: { id, ...where } }) : null;
  if (id && !existing) {
    return { status: "error", error: "not_found" };
  }
  const webhookUrl = input.webhookUrl.trim();
  if (!existing && webhookUrl === "") {
    return { status: "error", error: "webhook_required" };
  }
  const data = {
    name: input.name,
    events: input.events,
    locale: input.locale,
    enabled: input.enabled,
    ...(webhookUrl !== "" ? { webhookUrl: encryptSecret(webhookUrl, env().APP_KEY), lastError: null } : {}),
  };
  if (existing) {
    const updated = await db().notificationTarget.update({ where: { id: existing.id }, data });
    await logTargetEvent(actor, scope, "updated", updated);
    return { status: "ok", data: { id: updated.id } };
  }
  const limit = scope.kind === "server" ? NOTIFICATION_TARGETS_PER_SERVER : NOTIFICATION_TARGETS_GLOBAL;
  if ((await db().notificationTarget.count({ where })) >= limit) {
    return { status: "error", error: "limit" };
  }
  const created = await db().notificationTarget.create({
    data: {
      ...data,
      webhookUrl: encryptSecret(webhookUrl, env().APP_KEY),
      serverId: where.serverId,
      createdById: actor.user.id,
    },
  });
  await logTargetEvent(actor, scope, "created", created);
  return { status: "ok", data: { id: created.id } };
}

export async function deleteNotificationTarget(
  actor: CurrentSession,
  scope: NotificationScope,
  id: string,
): Promise<NotificationResult> {
  const target = await db().notificationTarget.findFirst({ where: { id, ...scopeWhere(scope) } });
  if (!target) {
    return { status: "error", error: "not_found" };
  }
  await db().notificationTarget.delete({ where: { id: target.id } });
  await logTargetEvent(actor, scope, "deleted", target);
  return { status: "ok", data: undefined };
}

/** Schickt sofort eine Testnachricht (am Ausgang vorbei), damit Fehler direkt sichtbar sind. */
export async function sendTestNotification(
  actor: CurrentSession,
  scope: NotificationScope,
  id: string,
): Promise<NotificationResult | { status: "failed"; message: string }> {
  const target = await db().notificationTarget.findFirst({ where: { id, ...scopeWhere(scope) } });
  if (!target) {
    return { status: "error", error: "not_found" };
  }
  let url: string;
  try {
    url = decryptSecret(target.webhookUrl, env().APP_KEY);
  } catch {
    return { status: "error", error: "unreadable" };
  }
  const general = await getSettings("general");
  const server =
    scope.kind === "server"
      ? await db().server.findUnique({ where: { id: scope.serverId }, select: { name: true, shortId: true } })
      : null;
  const payload = buildDiscordMessage(
    "test",
    { ...(server ? { server } : {}), at: new Date().toISOString() },
    {
      locale: localeSchema.safeParse(target.locale).data ?? general.defaultLocale,
      appUrl: env().APP_URL,
      panelName: general.panelName,
    },
  );
  const result = await sendDiscordWebhook(url, payload);
  await logTargetEvent(actor, scope, "tested", target);
  if (result.ok) {
    await db().notificationTarget.update({
      where: { id: target.id },
      data: { lastSentAt: new Date(), lastError: null },
    });
    return { status: "ok", data: undefined };
  }
  await db().notificationTarget.update({ where: { id: target.id }, data: { lastError: result.message } });
  return { status: "failed", message: result.message };
}
