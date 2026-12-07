import "server-only";
import { logActivity } from "../activity";
import type { CurrentSession } from "../auth/session";
import { db } from "../db";
import { getRequestMeta } from "../request";

export async function listLocations() {
  return db().location.findMany({
    orderBy: { short: "asc" },
    include: { _count: { select: { nodes: true } } },
  });
}

export async function saveLocation(
  actor: CurrentSession,
  input: { id: string | null; short: string; description: string | null },
): Promise<{ status: "ok"; id: string } | { status: "error"; error: "short_taken" | "not_found" }> {
  const clash = await db().location.findUnique({ where: { short: input.short }, select: { id: true } });
  if (clash && clash.id !== input.id) {
    return { status: "error", error: "short_taken" };
  }
  const meta = await getRequestMeta();
  if (input.id) {
    const updated = await db().location.updateMany({
      where: { id: input.id },
      data: { short: input.short, description: input.description },
    });
    if (updated.count === 0) {
      return { status: "error", error: "not_found" };
    }
    await logActivity({
      event: "admin:location.updated",
      actorId: actor.user.id,
      ip: meta.ip,
      properties: { locationId: input.id, short: input.short },
    });
    return { status: "ok", id: input.id };
  }
  const location = await db().location.create({
    data: { short: input.short, description: input.description },
  });
  await logActivity({
    event: "admin:location.created",
    actorId: actor.user.id,
    ip: meta.ip,
    properties: { locationId: location.id, short: location.short },
  });
  return { status: "ok", id: location.id };
}

/** Standorte mit Nodes lassen sich nicht löschen. */
export async function deleteLocation(
  actor: CurrentSession,
  id: string,
): Promise<{ status: "ok" } | { status: "error"; error: "not_found" | "has_nodes" }> {
  const location = await db().location.findUnique({
    where: { id },
    include: { _count: { select: { nodes: true } } },
  });
  if (!location) {
    return { status: "error", error: "not_found" };
  }
  if (location._count.nodes > 0) {
    return { status: "error", error: "has_nodes" };
  }
  await db().location.delete({ where: { id } });
  const meta = await getRequestMeta();
  await logActivity({
    event: "admin:location.deleted",
    actorId: actor.user.id,
    ip: meta.ip,
    properties: { locationId: id, short: location.short },
  });
  return { status: "ok" };
}
