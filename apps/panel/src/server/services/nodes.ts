import "server-only";
import { randomUUID } from "node:crypto";
import {
  NODE_OFFLINE_AFTER_MS,
  nodeState,
  toTimeline,
  type MetricPoint,
  type DaemonSystemInfo,
  type MetricSlot,
  type NodeState,
} from "@gsp/shared";
import {
  DaemonError,
  decryptSecret,
  encryptSecret,
  fetchDaemonSystem,
  generateId,
  generateToken,
  type DaemonErrorKind,
  type DaemonTarget,
} from "@gsp/shared/server";
import type { Node, NodeScheme } from "@gsp/db";
import { logActivity } from "../activity";
import type { CurrentSession } from "../auth/session";
import { db } from "../db";
import { env } from "../env";
import { getRequestMeta } from "../request";
import { renderNodeConfig } from "./node-config";

export { NODE_OFFLINE_AFTER_MS };

export interface NodeInput {
  name: string;
  description: string | null;
  locationId: string;
  public: boolean;
  fqdn: string;
  scheme: NodeScheme;
  behindProxy: boolean;
  daemonPort: number;
  sftpPort: number;
  memory: number;
  memoryOverallocate: number;
  disk: number;
  diskOverallocate: number;
  uploadSizeMb: number;
  maintenance: boolean;
}

export type NodeError = "not_found" | "location_not_found" | "name_taken" | "has_servers";

const TOKEN_ID_LENGTH = 16;

export function daemonTarget(
  node: Pick<Node, "scheme" | "fqdn" | "daemonPort" | "tokenId" | "token">,
): DaemonTarget {
  return {
    scheme: node.scheme,
    fqdn: node.fqdn,
    daemonPort: node.daemonPort,
    tokenId: node.tokenId,
    token: decryptSecret(node.token, env().APP_KEY),
  };
}

export interface NodeUsage {
  cpu: number;
  memUsed: number;
  memTotal: number;
  diskUsed: number;
  diskTotal: number;
  ts: Date;
}

export interface NodeListItem {
  id: string;
  name: string;
  fqdn: string;
  location: string;
  maintenance: boolean;
  state: NodeState;
  /** Zuletzt gemeldete API-Version des Daemons; null, solange unbekannt */
  daemonApiVersion: number | null;
  servers: number;
  allocations: number;
  memory: number;
  memoryOverallocate: number;
  disk: number;
  diskOverallocate: number;
  allocatedMemory: number;
  allocatedDisk: number;
  usage: NodeUsage | null;
}

/** Letzter Minutenwert, falls er nicht älter als die Offline-Grenze ist. */
async function latestUsage(nodeId: string, now: number): Promise<NodeUsage | null> {
  const row = await db().nodeMetric.findFirst({
    where: { nodeId, resolution: "MINUTE", ts: { gte: new Date(now - NODE_OFFLINE_AFTER_MS * 2) } },
    orderBy: { ts: "desc" },
  });
  if (!row) {
    return null;
  }
  return {
    cpu: row.cpu,
    memUsed: Number(row.memUsed),
    memTotal: Number(row.memTotal),
    diskUsed: Number(row.diskUsed),
    diskTotal: Number(row.diskTotal),
    ts: row.ts,
  };
}

export async function listNodes(now: number): Promise<NodeListItem[]> {
  const nodes = await db().node.findMany({
    orderBy: { name: "asc" },
    include: {
      location: { select: { short: true } },
      _count: { select: { servers: true, allocations: true } },
    },
  });
  const sums = await db().server.groupBy({ by: ["nodeId"], _sum: { memory: true, disk: true } });
  const sumByNode = new Map(sums.map((entry) => [entry.nodeId, entry._sum]));
  return Promise.all(
    nodes.map(async (node) => ({
      id: node.id,
      name: node.name,
      fqdn: node.fqdn,
      location: node.location.short,
      maintenance: node.maintenance,
      state: nodeState(node.lastSeenAt, now),
      daemonApiVersion: node.daemonApiVersion,
      servers: node._count.servers,
      allocations: node._count.allocations,
      memory: node.memory,
      memoryOverallocate: node.memoryOverallocate,
      disk: node.disk,
      diskOverallocate: node.diskOverallocate,
      allocatedMemory: sumByNode.get(node.id)?.memory ?? 0,
      allocatedDisk: sumByNode.get(node.id)?.disk ?? 0,
      usage: await latestUsage(node.id, now),
    })),
  );
}

export async function getNode(id: string) {
  return db().node.findUnique({
    where: { id },
    include: { location: true, _count: { select: { servers: true, allocations: true } } },
  });
}

export async function getNodeCapacityUse(nodeId: string): Promise<{ memory: number; disk: number }> {
  const sums = await db().server.aggregate({ where: { nodeId }, _sum: { memory: true, disk: true } });
  return { memory: sums._sum.memory ?? 0, disk: sums._sum.disk ?? 0 };
}

export { latestUsage as getNodeUsage };

async function checkNodeInput(input: NodeInput, id: string | null): Promise<NodeError | null> {
  if ((await db().location.count({ where: { id: input.locationId } })) === 0) {
    return "location_not_found";
  }
  const clash = await db().node.findFirst({ where: { name: input.name }, select: { id: true } });
  if (clash && clash.id !== id) {
    return "name_taken";
  }
  return null;
}

export async function createNode(
  actor: CurrentSession,
  input: NodeInput,
): Promise<{ status: "ok"; id: string } | { status: "error"; error: NodeError }> {
  const error = await checkNodeInput(input, null);
  if (error) {
    return { status: "error", error };
  }
  const node = await db().node.create({
    data: {
      ...input,
      uuid: randomUUID(),
      tokenId: generateId(TOKEN_ID_LENGTH),
      token: encryptSecret(generateToken(32), env().APP_KEY),
    },
  });
  const meta = await getRequestMeta();
  await logActivity({
    event: "admin:node.created",
    actorId: actor.user.id,
    ip: meta.ip,
    properties: { nodeId: node.id, name: node.name, fqdn: node.fqdn },
  });
  return { status: "ok", id: node.id };
}

export async function updateNode(
  actor: CurrentSession,
  id: string,
  input: NodeInput,
): Promise<{ status: "ok" } | { status: "error"; error: NodeError }> {
  if ((await db().node.count({ where: { id } })) === 0) {
    return { status: "error", error: "not_found" };
  }
  const error = await checkNodeInput(input, id);
  if (error) {
    return { status: "error", error };
  }
  await db().node.update({ where: { id }, data: input });
  const meta = await getRequestMeta();
  await logActivity({
    event: "admin:node.updated",
    actorId: actor.user.id,
    ip: meta.ip,
    properties: { nodeId: id, name: input.name, fqdn: input.fqdn, maintenance: input.maintenance },
  });
  return { status: "ok" };
}

/** Löscht eine Node samt Allocations und Messwerten; Nodes mit Servern bleiben bestehen. */
export async function deleteNode(
  actor: CurrentSession,
  id: string,
): Promise<{ status: "ok" } | { status: "error"; error: NodeError }> {
  const node = await db().node.findUnique({
    where: { id },
    include: { _count: { select: { servers: true } } },
  });
  if (!node) {
    return { status: "error", error: "not_found" };
  }
  if (node._count.servers > 0) {
    return { status: "error", error: "has_servers" };
  }
  const activeTransfers = await db().serverTransfer.count({
    where: { OR: [{ oldNodeId: id }, { newNodeId: id }], status: { in: ["PENDING", "RUNNING"] } },
  });
  if (activeTransfers > 0) {
    return { status: "error", error: "has_servers" };
  }
  // Abgeschlossene Transfers sind nur Verlauf; sie würden das Löschen der Node sonst blockieren
  await db().$transaction([
    db().serverTransfer.deleteMany({ where: { OR: [{ oldNodeId: id }, { newNodeId: id }] } }),
    db().node.delete({ where: { id } }),
  ]);
  const meta = await getRequestMeta();
  await logActivity({
    event: "admin:node.deleted",
    actorId: actor.user.id,
    ip: meta.ip,
    properties: { nodeId: id, name: node.name, fqdn: node.fqdn },
  });
  return { status: "ok" };
}

/** Erzeugt einen neuen Token; der Daemon braucht danach die neue Konfiguration. */
export async function resetNodeToken(actor: CurrentSession, id: string): Promise<boolean> {
  const updated = await db().node.updateMany({
    where: { id },
    data: { tokenId: generateId(TOKEN_ID_LENGTH), token: encryptSecret(generateToken(32), env().APP_KEY) },
  });
  if (updated.count === 0) {
    return false;
  }
  const meta = await getRequestMeta();
  await logActivity({
    event: "admin:node.token.reset",
    actorId: actor.user.id,
    ip: meta.ip,
    properties: { nodeId: id },
  });
  return true;
}

export function nodeConfigFor(node: Node): string {
  const target = daemonTarget(node);
  return renderNodeConfig({
    uuid: node.uuid,
    name: node.name,
    fqdn: node.fqdn,
    scheme: node.scheme,
    behindProxy: node.behindProxy,
    daemonPort: node.daemonPort,
    sftpPort: node.sftpPort,
    uploadSizeMb: node.uploadSizeMb,
    tokenId: target.tokenId,
    token: target.token,
    panelUrl: env().APP_URL,
  });
}

export type SystemCheck =
  | { ok: true; info: DaemonSystemInfo; latencyMs: number }
  /** `detail`: sprachneutraler technischer Grund (z. B. ECONNREFUSED) nur bei „unreachable“; `status` bei HTTP-Antworten. */
  | { ok: false; kind: DaemonErrorKind; detail: string | null; status: number | null };

/** Fragt den Daemon direkt ab (Live-Status auf der Node-Seite). */
export async function checkNodeSystem(node: Node): Promise<SystemCheck> {
  const started = performance.now();
  try {
    const info = await fetchDaemonSystem(daemonTarget(node), { timeoutMs: 4000 });
    return { ok: true, info, latencyMs: performance.now() - started };
  } catch (error) {
    if (error instanceof DaemonError) {
      return {
        ok: false,
        kind: error.kind,
        detail: error.kind === "unreachable" ? error.message : null,
        status: error.status,
      };
    }
    return {
      ok: false,
      kind: "unreachable",
      detail: error instanceof Error ? error.message : String(error),
      status: null,
    };
  }
}

export const METRIC_RANGES = ["1h", "24h", "7d"] as const;
export type MetricRange = (typeof METRIC_RANGES)[number];

const MINUTE_MS = 60_000;
const RANGE_CONFIG: Record<MetricRange, { durationMs: number; stepMs: number }> = {
  "1h": { durationMs: 60 * MINUTE_MS, stepMs: MINUTE_MS },
  "24h": { durationMs: 24 * 60 * MINUTE_MS, stepMs: 5 * MINUTE_MS },
  "7d": { durationMs: 7 * 24 * 60 * MINUTE_MS, stepMs: 30 * MINUTE_MS },
};

/** Beginn des Zeitraums, den die Graphen für range zeigen. */
export function metricRangeStart(range: MetricRange, now: number): Date {
  return new Date(now - RANGE_CONFIG[range].durationMs);
}

/** Auflösungen, die für range gelesen werden: Minutenwerte (letzte 24 h), für 7 Tage auch 15-Minuten-Mittel. */
export function metricRangeResolutions(range: MetricRange): ("MINUTE" | "QUARTER")[] {
  return range === "7d" ? ["MINUTE", "QUARTER"] : ["MINUTE"];
}

/**
 * Legt Minutenwerte und 15-Minuten-Mittel auf das feste Raster von range. Viertelstunden-Netzwerte beziehen
 * sich auf 15 Minuten, Minutenwerte auf eine; daher getrennt auf das Raster legen. Minutenwerte haben Vorrang.
 */
export function buildMetricSeries(
  points: readonly (MetricPoint & { resolution: string })[],
  range: MetricRange,
  now: number,
): MetricSlot[] {
  const { durationMs, stepMs } = RANGE_CONFIG[range];
  const from = now - durationMs;
  const minutes = toTimeline(
    points.filter((point) => point.resolution === "MINUTE"),
    from,
    now,
    stepMs,
    MINUTE_MS,
  );
  if (range !== "7d") {
    return minutes;
  }
  const quarters = toTimeline(
    points.filter((point) => point.resolution === "QUARTER"),
    from,
    now,
    stepMs,
    15 * MINUTE_MS,
  );
  return minutes.map((slot, index) => (slot.cpu === null ? (quarters[index] ?? slot) : slot));
}

/** Zeitreihe einer Node für die Graphen. */
export async function loadNodeSeries(nodeId: string, range: MetricRange, now: number): Promise<MetricSlot[]> {
  const rows = await db().nodeMetric.findMany({
    where: {
      nodeId,
      ts: { gte: metricRangeStart(range, now) },
      resolution: { in: metricRangeResolutions(range) },
    },
    orderBy: { ts: "asc" },
  });
  return buildMetricSeries(
    rows.map((row) => ({
      ts: row.ts,
      resolution: row.resolution,
      cpu: row.cpu,
      memUsed: Number(row.memUsed),
      memTotal: Number(row.memTotal),
      diskUsed: Number(row.diskUsed),
      diskTotal: Number(row.diskTotal),
      netRx: Number(row.netRx),
      netTx: Number(row.netTx),
    })),
    range,
    now,
  );
}
