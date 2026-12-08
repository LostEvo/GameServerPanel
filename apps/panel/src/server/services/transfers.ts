import "server-only";
import {
  abortDaemonTransfer,
  DaemonError,
  daemonTransferArchiveUrl,
  deleteDaemonServer,
  fetchDaemonServer,
  fetchDaemonTransfer,
  prepareDaemonTransfer,
  sendDaemonTransfer,
  signDaemonToken,
} from "@gsp/shared/server";
import type { DaemonTransferStatus, RemoteTransferResult } from "@gsp/shared";
import { type Prisma, type Node, type ServerTransfer } from "@gsp/db";
import { logActivity } from "../activity";
import type { CurrentSession } from "../auth/session";
import { db } from "../db";
import { env } from "../env";
import { getRequestMeta } from "../request";
import { daemonSigningKey } from "./console";
import { notify } from "./notifications";
import { daemonTarget } from "./nodes";
import {
  capacityError,
  loadServer,
  serverDaemonConfig,
  toDaemonFailure,
  type DaemonFailure,
} from "./servers";

/**
 * Transfer eines Servers auf eine andere Node (Ablauf: daemon/internal/transfer).
 *
 * 1. Panel: Server auf `transferring`, neue Allocations reservieren, Transfer anlegen (PENDING).
 * 2. Ziel-Node: Server leer und gesperrt anlegen (POST /api/transfers).
 * 3. Quell-Node: Server stoppen und mit Einmal-Token an das Ziel senden (RUNNING).
 * 4. Ziel meldet Erfolg → Server wechselt die Node, alte Allocations frei, Quelle löscht ihn.
 *    Fehler (Ziel oder Quelle) oder Abbruch → neue Allocations frei, Ziel löscht ihn, Quelle gibt ihn frei.
 *
 * Gehen Meldungen verloren, gleicht `reconcileTransfer` beim Anzeigen mit beiden Nodes ab.
 */

/** Gültigkeit des Tokens für die Annahme beim Ziel (geprüft nur am Anfang des Datenstroms) */
const TRANSFER_TOKEN_SECONDS = 15 * 60;
/** Ab diesem Alter fragt der Abgleich die Nodes, ob ein offener Transfer noch läuft */
const RECONCILE_AFTER_MS = 2 * 60_000;
const ACTIVE = ["PENDING", "RUNNING"] as const;

export type TransferError =
  | "not_found"
  | "node_not_found"
  | "same_node"
  | "busy"
  | "backup_running"
  | "allocation_unavailable"
  | "capacity_memory"
  | "capacity_disk"
  | "not_running"
  | "daemon_source"
  | "daemon_target";

export type TransferResult =
  { status: "ok" } | { status: "error"; error: TransferError; daemon?: DaemonFailure };

export interface TransferInput {
  nodeId: string;
  allocationId: string;
  allocationIds: string[];
}

type TransferWithNodes = ServerTransfer & { oldNode: Node; newNode: Node };

const withNodes = { oldNode: true, newNode: true } satisfies Prisma.ServerTransferInclude;

function idList(value: Prisma.JsonValue): string[] {
  return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : [];
}

function truncate(text: string, max = 1000): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

// ───────────────────────────── Anzeigen ─────────────────────────────

/** Mögliche Ziele: alle anderen Nodes mit ihren freien Allocations. */
export async function getTransferOptions(serverId: string) {
  const server = await db().server.findUnique({
    where: { id: serverId },
    select: { nodeId: true, memory: true, disk: true },
  });
  if (!server) {
    return null;
  }
  const nodes = await db().node.findMany({
    where: { id: { not: server.nodeId } },
    orderBy: { name: "asc" },
    select: {
      id: true,
      name: true,
      maintenance: true,
      location: { select: { short: true } },
      allocations: {
        where: { serverId: null },
        orderBy: [{ ip: "asc" }, { port: "asc" }],
        select: { id: true, ip: true, ipAlias: true, port: true },
        take: 2000,
      },
    },
  });
  return { nodes };
}

export interface TransferView {
  id: string;
  status: ServerTransfer["status"];
  oldNode: string;
  newNode: string;
  error: string | null;
  createdAt: Date;
  finishedAt: Date | null;
  cleanedAt: Date | null;
  backups: number;
  /** Fortschritt laut Quelle (nur bei offenen Transfers) */
  progress: { done: number; total: number } | null;
}

function toView(transfer: TransferWithNodes, progress: DaemonTransferStatus | null): TransferView {
  return {
    id: transfer.id,
    status: transfer.status,
    oldNode: transfer.oldNode.name,
    newNode: transfer.newNode.name,
    error: transfer.error,
    createdAt: transfer.createdAt,
    finishedAt: transfer.finishedAt,
    cleanedAt: transfer.cleanedAt,
    backups: idList(transfer.backupIds).length,
    progress: progress && progress.state !== "none" ? { done: progress.done, total: progress.total } : null,
  };
}

/** Offener Transfer mit Fortschritt und die letzten abgeschlossenen; gleicht vorher mit den Nodes ab. */
export async function getTransferOverview(serverId: string) {
  const transfers = await db().serverTransfer.findMany({
    where: { serverId },
    orderBy: { createdAt: "desc" },
    take: 10,
    include: withNodes,
  });
  const views: TransferView[] = [];
  for (const transfer of transfers) {
    const current = await reconcileTransfer(transfer);
    let progress: DaemonTransferStatus | null = null;
    if (current.status === "RUNNING") {
      const server = await db().server.findUnique({ where: { id: serverId }, select: { uuid: true } });
      if (server) {
        progress = await fetchDaemonTransfer(daemonTarget(current.oldNode), server.uuid).catch(() => null);
      }
    }
    views.push(toView(current, progress));
  }
  const active = views.find((view) => view.status === "PENDING" || view.status === "RUNNING") ?? null;
  return { active, history: views.filter((view) => view !== active) };
}

// ───────────────────────────── Starten ─────────────────────────────

class TransferAbort extends Error {
  constructor(readonly reason: TransferError) {
    super(reason);
  }
}

/**
 * Startet den Transfer. Der Server wird dabei auf der Quelle gestoppt; lokale Backups ziehen mit um.
 * Scheitert die Vorbereitung, wird alles zurückgenommen.
 */
export async function startTransfer(
  actor: CurrentSession,
  serverId: string,
  input: TransferInput,
): Promise<TransferResult> {
  const server = await db().server.findUnique({ where: { id: serverId }, include: { node: true } });
  if (!server) {
    return { status: "error", error: "not_found" };
  }
  if (server.status !== null && server.status !== "suspended") {
    return { status: "error", error: "busy" };
  }
  if (input.nodeId === server.nodeId) {
    return { status: "error", error: "same_node" };
  }
  const newNode = await db().node.findUnique({ where: { id: input.nodeId } });
  if (!newNode) {
    return { status: "error", error: "node_not_found" };
  }
  const capacity = await capacityError(newNode, server, null);
  if (capacity === "capacity_memory" || capacity === "capacity_disk") {
    return { status: "error", error: capacity };
  }
  const pendingBackups = await db().backup.count({ where: { serverId, completedAt: null } });
  if (pendingBackups > 0) {
    return { status: "error", error: "backup_running" };
  }
  const localBackups = await db().backup.findMany({
    where: { serverId, targetId: "local", isSuccessful: true },
    select: { uuid: true },
  });
  const oldAllocations = await db().allocation.findMany({
    where: { serverId, nodeId: server.nodeId },
    select: { id: true },
  });
  const wanted = Array.from(new Set([input.allocationId, ...input.allocationIds]));

  let transfer: ServerTransfer;
  try {
    transfer = await db().$transaction(async (tx) => {
      // Bedingtes Update: Ein zweiter Transfer (oder eine andere Aktion) kommt nicht dazwischen
      const claimed = await tx.server.updateMany({
        where: { id: serverId, status: server.status, nodeId: server.nodeId },
        data: { status: "transferring" },
      });
      if (claimed.count !== 1) {
        throw new TransferAbort("busy");
      }
      const allocations = await tx.allocation.updateMany({
        where: { id: { in: wanted }, nodeId: newNode.id, serverId: null },
        data: { serverId },
      });
      if (allocations.count !== wanted.length) {
        throw new TransferAbort("allocation_unavailable");
      }
      return tx.serverTransfer.create({
        data: {
          serverId,
          oldNodeId: server.nodeId,
          newNodeId: newNode.id,
          oldAllocationId: server.allocationId,
          newAllocationId: input.allocationId,
          oldAdditionalIds: oldAllocations
            .map((entry) => entry.id)
            .filter((id) => id !== server.allocationId),
          newAdditionalIds: wanted.filter((id) => id !== input.allocationId),
          backupIds: localBackups.map((entry) => entry.uuid),
          suspended: server.status === "suspended",
          actorId: actor.user.id,
        },
      });
    });
  } catch (error) {
    if (error instanceof TransferAbort) {
      return { status: "error", error: error.reason };
    }
    throw error;
  }

  const target = daemonTarget(newNode);
  const prepared = await prepareTarget(serverId, newNode, input.allocationId);
  if (prepared) {
    await rollbackStart(transfer, prepared.message);
    return { status: "error", error: "daemon_target", daemon: prepared };
  }
  const { token } = signDaemonToken(daemonSigningKey(), {
    issuer: env().APP_URL,
    userId: actor.user.id,
    nodeUuid: newNode.uuid,
    serverUuid: server.uuid,
    permissions: [],
    purpose: "transfer",
    lifetimeSeconds: TRANSFER_TOKEN_SECONDS,
  });
  try {
    await sendDaemonTransfer(daemonTarget(server.node), server.uuid, {
      url: daemonTransferArchiveUrl(target, server.uuid),
      token,
      backups: localBackups.map((entry) => entry.uuid),
    });
  } catch (error) {
    const failure = toDaemonFailure(error);
    await deleteDaemonServer(target, server.uuid).catch((cleanup: unknown) => {
      console.warn("Vorbereiteter Server auf der Ziel-Node nicht entfernt", server.uuid, String(cleanup));
    });
    await rollbackStart(transfer, failure.message);
    return { status: "error", error: "daemon_source", daemon: failure };
  }
  await db().serverTransfer.updateMany({
    where: { id: transfer.id, status: "PENDING" },
    data: { status: "RUNNING" },
  });
  const meta = await getRequestMeta();
  await logActivity({
    event: "admin:server.transfer.started",
    actorId: actor.user.id,
    serverId,
    ip: meta.ip,
    properties: { from: server.node.name, to: newNode.name, transferId: transfer.id },
  });
  return { status: "ok" };
}

/**
 * Legt den Server auf der Ziel-Node an. Ein Rest eines früheren, gescheiterten Transfers (Server im Zustand
 * failed oder prepared) wird vorher entfernt.
 */
async function prepareTarget(
  serverId: string,
  newNode: Node,
  allocationId: string,
): Promise<DaemonFailure | null> {
  const server = await loadServer(serverId);
  const allocation = await db().allocation.findUnique({ where: { id: allocationId } });
  if (!server || !allocation) {
    return { kind: "invalid_response", code: null, status: null, message: "Server nicht gefunden." };
  }
  const config = serverDaemonConfig({ ...server, nodeId: newNode.id, allocation });
  const target = daemonTarget(newNode);
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      await prepareDaemonTransfer(target, config);
      return null;
    } catch (error) {
      const stale =
        attempt === 0 &&
        error instanceof DaemonError &&
        (error.code === "transfer_server_exists" || error.code === "transfer_running");
      if (!stale || !(await removeStaleTarget(target, server.uuid))) {
        return toDaemonFailure(error);
      }
    }
  }
  return null;
}

/** Entfernt einen liegengebliebenen Server eines früheren Transfers, aber nie einen, der dort läuft. */
async function removeStaleTarget(target: ReturnType<typeof daemonTarget>, uuid: string): Promise<boolean> {
  try {
    const status = await fetchDaemonTransfer(target, uuid);
    if (status.direction !== "incoming" || (status.state !== "failed" && status.state !== "prepared")) {
      return false;
    }
    await deleteDaemonServer(target, uuid);
    return true;
  } catch {
    return false;
  }
}

async function rollbackStart(transfer: ServerTransfer, message: string): Promise<void> {
  await db().$transaction([
    db().allocation.updateMany({
      where: { serverId: transfer.serverId, nodeId: transfer.newNodeId },
      data: { serverId: null },
    }),
    db().server.update({
      where: { id: transfer.serverId },
      data: { status: transfer.suspended ? "suspended" : null },
    }),
    db().serverTransfer.update({
      where: { id: transfer.id },
      data: {
        status: "FAILED",
        error: truncate(message),
        finishedAt: new Date(),
        cleanedAt: new Date(),
      },
    }),
  ]);
}

// ───────────────────────────── Abschließen ─────────────────────────────

/** Ergebnis von einer der beiden Nodes (POST /api/remote/servers/{uuid}/transfer). */
export async function recordTransferResult(
  nodeId: string,
  uuid: string,
  result: RemoteTransferResult,
): Promise<boolean> {
  const server = await db().server.findUnique({ where: { uuid }, select: { id: true } });
  if (!server) {
    return false;
  }
  const transfer = await db().serverTransfer.findFirst({
    where: { serverId: server.id, OR: [{ oldNodeId: nodeId }, { newNodeId: nodeId }] },
    orderBy: { createdAt: "desc" },
    include: withNodes,
  });
  if (!transfer) {
    return false;
  }
  if (!ACTIVE.includes(transfer.status as (typeof ACTIVE)[number])) {
    // Späte oder doppelte Meldung zu einem abgeschlossenen Transfer
    return true;
  }
  if (result.successful) {
    // Erfolg zählt nur vom Ziel; die Quelle meldet nur Fehler
    if (transfer.newNodeId === nodeId) {
      await completeTransfer(transfer);
    }
    return true;
  }
  const side = transfer.newNodeId === nodeId ? "Ziel" : "Quelle";
  await failTransfer(transfer, `${side}: ${result.error ?? "Unbekannter Fehler."}`, null);
  return true;
}

/** Erfolg: Der Server wechselt die Node, danach wird er auf der Quelle gelöscht. */
async function completeTransfer(transfer: TransferWithNodes): Promise<void> {
  const done = await db().$transaction(async (tx) => {
    const claimed = await tx.serverTransfer.updateMany({
      where: { id: transfer.id, status: { in: [...ACTIVE] } },
      data: { status: "SUCCESS", finishedAt: new Date() },
    });
    if (claimed.count !== 1) {
      return false;
    }
    await tx.allocation.updateMany({
      where: { serverId: transfer.serverId, nodeId: transfer.oldNodeId },
      data: { serverId: null },
    });
    await tx.server.update({
      where: { id: transfer.serverId },
      data: {
        nodeId: transfer.newNodeId,
        allocationId: transfer.newAllocationId,
        status: transfer.suspended ? "suspended" : null,
      },
    });
    return true;
  });
  if (!done) {
    return;
  }
  await logActivity({
    event: "server:transfer.completed",
    serverId: transfer.serverId,
    properties: { from: transfer.oldNode.name, to: transfer.newNode.name, transferId: transfer.id },
  });
  await notifyTransfer(transfer, "transfer.completed");
  await cleanupAfter({ ...transfer, status: "SUCCESS" });
}

async function notifyTransfer(
  transfer: TransferWithNodes,
  event: "transfer.completed" | "transfer.failed",
  error?: string,
): Promise<void> {
  const server = await db().server.findUnique({
    where: { id: transfer.serverId },
    select: { name: true, shortId: true },
  });
  if (!server) {
    return;
  }
  await notify(event, {
    serverId: transfer.serverId,
    data: {
      server,
      fromNode: transfer.oldNode.name,
      toNode: transfer.newNode.name,
      ...(error ? { error } : {}),
    },
  });
}

/** Fehler oder Abbruch: Der Server bleibt auf der Quelle und wird dort wieder frei. */
async function failTransfer(
  transfer: TransferWithNodes,
  message: string,
  actor: CurrentSession | null,
): Promise<boolean> {
  const done = await db().$transaction(async (tx) => {
    const claimed = await tx.serverTransfer.updateMany({
      where: { id: transfer.id, status: { in: [...ACTIVE] } },
      data: { status: "FAILED", error: truncate(message), finishedAt: new Date() },
    });
    if (claimed.count !== 1) {
      return false;
    }
    await tx.allocation.updateMany({
      where: { serverId: transfer.serverId, nodeId: transfer.newNodeId },
      data: { serverId: null },
    });
    await tx.server.update({
      where: { id: transfer.serverId },
      data: { status: transfer.suspended ? "suspended" : null },
    });
    return true;
  });
  if (!done) {
    return false;
  }
  if (actor) {
    const meta = await getRequestMeta();
    await logActivity({
      event: "admin:server.transfer.cancelled",
      actorId: actor.user.id,
      serverId: transfer.serverId,
      ip: meta.ip,
      properties: { to: transfer.newNode.name, transferId: transfer.id },
    });
  } else {
    await logActivity({
      event: "server:transfer.failed",
      serverId: transfer.serverId,
      properties: { to: transfer.newNode.name, error: truncate(message, 300), transferId: transfer.id },
    });
    // Ein Abbruch durch einen Admin ist kein Fehler, über den jemand informiert werden muss
    await notifyTransfer(transfer, "transfer.failed", truncate(message, 500));
  }
  await cleanupAfter({ ...transfer, status: "FAILED" });
  return true;
}

/**
 * Räumt die Node ab, die den Server nicht mehr hat: bei Erfolg die Quelle (Server, übertragene Backups),
 * bei einem Fehler das Ziel; die Quelle gibt den Server dann wieder frei. Fehler bleiben offen und werden
 * beim nächsten Abgleich wiederholt.
 */
async function cleanupAfter(transfer: TransferWithNodes): Promise<void> {
  const server = await db().server.findUnique({ where: { id: transfer.serverId }, select: { uuid: true } });
  if (!server) {
    return;
  }
  const ignoreMissing = (error: unknown) => {
    if (!(error instanceof DaemonError && error.code === "server_not_found")) {
      throw error;
    }
  };
  try {
    if (transfer.status === "SUCCESS") {
      await deleteDaemonServer(daemonTarget(transfer.oldNode), server.uuid).catch(ignoreMissing);
    } else {
      await deleteDaemonServer(daemonTarget(transfer.newNode), server.uuid).catch(ignoreMissing);
      await abortDaemonTransfer(daemonTarget(transfer.oldNode), server.uuid).catch(ignoreMissing);
    }
    await db().serverTransfer.update({ where: { id: transfer.id }, data: { cleanedAt: new Date() } });
  } catch (error) {
    console.warn(
      "Transfer nicht aufgeräumt, neuer Versuch beim nächsten Abgleich",
      transfer.id,
      String(error),
    );
  }
}

/** Bricht einen offenen Transfer ab. */
export async function cancelTransfer(actor: CurrentSession, serverId: string): Promise<TransferResult> {
  const transfer = await db().serverTransfer.findFirst({
    where: { serverId, status: { in: [...ACTIVE] } },
    include: withNodes,
  });
  if (!transfer) {
    return { status: "error", error: "not_running" };
  }
  const cancelled = await failTransfer(transfer, "Von einem Admin abgebrochen.", actor);
  return cancelled ? { status: "ok" } : { status: "error", error: "not_running" };
}

// ───────────────────────────── Abgleich ─────────────────────────────

/**
 * Gleicht einen Transfer mit den Nodes ab, falls Meldungen verloren gegangen sind (Panel oder Node waren
 * nicht erreichbar). Nicht erreichbare Nodes ändern nichts. Liefert den aktuellen Stand.
 */
export async function reconcileTransfer(transfer: TransferWithNodes): Promise<TransferWithNodes> {
  if (transfer.status === "SUCCESS" || transfer.status === "FAILED") {
    if (!transfer.cleanedAt) {
      await cleanupAfter(transfer);
      return (
        (await db().serverTransfer.findUnique({ where: { id: transfer.id }, include: withNodes })) ?? transfer
      );
    }
    return transfer;
  }
  if (Date.now() - transfer.createdAt.getTime() < RECONCILE_AFTER_MS) {
    return transfer;
  }
  const server = await db().server.findUnique({ where: { id: transfer.serverId }, select: { uuid: true } });
  if (!server) {
    return transfer;
  }
  let outcome: { successful: true } | { successful: false; message: string } | null;
  try {
    outcome = await probeTransfer(transfer, server.uuid);
  } catch {
    // Eine Node ist nicht erreichbar: später erneut
    return transfer;
  }
  if (outcome) {
    if (outcome.successful) {
      await completeTransfer(transfer);
    } else {
      await failTransfer(transfer, outcome.message, null);
    }
  }
  return (
    (await db().serverTransfer.findUnique({ where: { id: transfer.id }, include: withNodes })) ?? transfer
  );
}

/** Fragt beide Nodes; null heißt „läuft noch“. Wirft, wenn eine Node nicht antwortet. */
async function probeTransfer(
  transfer: TransferWithNodes,
  uuid: string,
): Promise<{ successful: true } | { successful: false; message: string } | null> {
  const [source, target] = await Promise.all([
    fetchDaemonTransfer(daemonTarget(transfer.oldNode), uuid),
    fetchDaemonTransfer(daemonTarget(transfer.newNode), uuid),
  ]);
  if (target.state === "failed") {
    return { successful: false, message: `Ziel: ${target.error ?? "Unbekannter Fehler."}` };
  }
  if (target.state === "receiving" || source.state === "sending") {
    return null;
  }
  if (target.state === "none") {
    // Kein Transfer mehr auf dem Ziel: entweder fertig empfangen oder nie angelegt
    try {
      const state = await fetchDaemonServer(daemonTarget(transfer.newNode), uuid);
      if (!state.transferring) {
        return { successful: true };
      }
    } catch (error) {
      if (!(error instanceof DaemonError && error.code === "server_not_found")) {
        throw error;
      }
    }
    return { successful: false, message: "Ziel: Der Server ist auf der Ziel-Node nicht angekommen." };
  }
  // Ziel wartet (prepared), aber die Quelle sendet nicht (mehr): z. B. nach einem Neustart der Quelle
  if (source.state === "none") {
    return { successful: false, message: "Quelle: Das Senden wurde unterbrochen." };
  }
  return null;
}
