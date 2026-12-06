import "server-only";
import type { Prisma } from "@gsp/db";
import { logActivity } from "../activity";
import type { CurrentSession } from "../auth/session";
import { db } from "../db";
import { getRequestMeta } from "../request";

export const ALLOCATIONS_PAGE_SIZE = 50;

export type AllocationFilter = "all" | "free" | "assigned";

export async function listAllocations(
  nodeId: string,
  input: { query: string; page: number; filter: AllocationFilter },
) {
  const query = input.query.trim();
  const port = /^\d{1,5}$/.test(query) ? Number(query) : null;
  const where: Prisma.AllocationWhereInput = {
    nodeId,
    ...(query
      ? {
          OR: [
            { ip: { contains: query } },
            { ipAlias: { contains: query } },
            { notes: { contains: query } },
            ...(port !== null ? [{ port }] : []),
          ],
        }
      : {}),
    ...(input.filter === "free" ? { serverId: null } : {}),
    ...(input.filter === "assigned" ? { serverId: { not: null } } : {}),
  };
  const [total, items, ips] = await Promise.all([
    db().allocation.count({ where }),
    db().allocation.findMany({
      where,
      orderBy: [{ ip: "asc" }, { port: "asc" }],
      skip: (input.page - 1) * ALLOCATIONS_PAGE_SIZE,
      take: ALLOCATIONS_PAGE_SIZE,
      include: { server: { select: { id: true, name: true, shortId: true } } },
    }),
    db().allocation.findMany({
      where: { nodeId },
      distinct: ["ip"],
      select: { ip: true },
      orderBy: { ip: "asc" },
    }),
  ]);
  return {
    total,
    items,
    ips: ips.map((entry) => entry.ip),
    pageCount: Math.max(1, Math.ceil(total / ALLOCATIONS_PAGE_SIZE)),
  };
}

/** Legt Allocations an; bereits vorhandene Kombinationen aus IP und Port werden übersprungen. */
export async function createAllocations(
  actor: CurrentSession,
  nodeId: string,
  input: { ip: string; ports: number[]; ipAlias: string | null; notes: string | null },
): Promise<{ status: "ok"; created: number; skipped: number } | { status: "error"; error: "not_found" }> {
  if ((await db().node.count({ where: { id: nodeId } })) === 0) {
    return { status: "error", error: "not_found" };
  }
  const result = await db().allocation.createMany({
    data: input.ports.map((port) => ({
      nodeId,
      ip: input.ip,
      port,
      ipAlias: input.ipAlias,
      notes: input.notes,
    })),
    skipDuplicates: true,
  });
  const meta = await getRequestMeta();
  await logActivity({
    event: "admin:allocations.created",
    actorId: actor.user.id,
    ip: meta.ip,
    properties: {
      nodeId,
      ip: input.ip,
      created: result.count,
      first: input.ports[0] ?? 0,
      last: input.ports.at(-1) ?? 0,
    },
  });
  return { status: "ok", created: result.count, skipped: input.ports.length - result.count };
}

/** Löscht nur freie Allocations; zugewiesene bleiben unangetastet. */
export async function deleteAllocations(
  actor: CurrentSession,
  nodeId: string,
  ids: string[],
): Promise<{ deleted: number; skipped: number }> {
  const result = await db().allocation.deleteMany({ where: { nodeId, id: { in: ids }, serverId: null } });
  const meta = await getRequestMeta();
  await logActivity({
    event: "admin:allocations.deleted",
    actorId: actor.user.id,
    ip: meta.ip,
    properties: { nodeId, deleted: result.count },
  });
  return { deleted: result.count, skipped: ids.length - result.count };
}

export async function updateAllocation(
  actor: CurrentSession,
  nodeId: string,
  id: string,
  input: { ipAlias: string | null; notes: string | null },
): Promise<boolean> {
  const updated = await db().allocation.updateMany({ where: { id, nodeId }, data: input });
  if (updated.count === 0) {
    return false;
  }
  const meta = await getRequestMeta();
  await logActivity({
    event: "admin:allocation.updated",
    actorId: actor.user.id,
    ip: meta.ip,
    properties: { nodeId, allocationId: id },
  });
  return true;
}
