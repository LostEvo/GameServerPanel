import "server-only";
import { randomUUID } from "node:crypto";
import type { Backup, Node, Server } from "@gsp/db";
import {
  BACKUP_STALE_GRACE_MS,
  backupsToPrune,
  toDaemonBackupTarget,
  type DaemonBackupJob,
  type RemoteBackupDetails,
  type RemoteBackupResult,
  type RemoteRestoreResult,
  type NotificationEvent,
} from "@gsp/shared";
import {
  createDaemonBackup,
  daemonBackupDownloadPath,
  daemonBaseUrl,
  DaemonError,
  deleteDaemonBackup,
  listDaemonBackupJobs,
  restoreDaemonBackup,
  signDaemonToken,
} from "@gsp/shared/server";
import { logActivity, type ActivityEvent } from "../activity";
import type { ServerAccess } from "../auth/server-access";
import { db } from "../db";
import { env } from "../env";
import { getRequestMeta } from "../request";
import {
  daemonBackupTarget,
  readTargetConfig,
  storeRefreshedTargetParams,
  toTargetType,
} from "./backup-targets";
import { daemonSigningKey } from "./console";
import { daemonTarget } from "./nodes";
import { notify } from "./notifications";
import { toDaemonFailure, type DaemonFailure } from "./servers";

/** Download-Links für Backups gelten einmal und nur kurz. */
const DOWNLOAD_TOKEN_SECONDS = 60;
/** Meldung für Backups, die der Daemon nicht mehr kennt (z. B. nach einem Neustart der Node) */
const ABORTED_MESSAGE = "Abgebrochen: Die Node kennt den Auftrag nicht mehr (Neustart?).";

export type BackupStatus = "running" | "successful" | "failed";

export interface BackupRow {
  id: string;
  uuid: string;
  name: string;
  status: BackupStatus;
  error: string | null;
  bytes: bigint;
  checksum: string | null;
  locked: boolean;
  restoring: boolean;
  target: { name: string; type: string } | null;
  createdAt: Date;
  completedAt: Date | null;
  /** Fortschritt eines laufenden Auftrags in Byte */
  progress: { done: number; total: number } | null;
}

export interface BackupOverview {
  backups: BackupRow[];
  /** Höchstzahl laut Server-Limit (0 = keine Backups) */
  limit: number;
  /** Zählt gegen das Limit: laufende und erfolgreiche Backups */
  used: number;
  /** Ein Auftrag läuft (Anlegen oder Zurückspielen) */
  busy: boolean;
  /** Die Node hat nicht geantwortet; Fortschritt und Abgleich fehlen dann */
  daemonUnavailable: boolean;
}

export type BackupError =
  | "not_found"
  | "disabled"
  | "limit"
  | "busy"
  | "locked"
  | "not_successful"
  | "suspended"
  | "installing"
  | "importing"
  | "restoring"
  | "transferring"
  | "target_unavailable";

export type BackupResult<T = undefined> =
  | { status: "ok"; data: T }
  | { status: "error"; error: BackupError }
  | { status: "daemon"; failure: DaemonFailure };

type ServerWithNode = Server & { node: Node };

function statusOf(backup: Pick<Backup, "completedAt" | "isSuccessful">): BackupStatus {
  if (!backup.completedAt) {
    return "running";
  }
  return backup.isSuccessful ? "successful" : "failed";
}

/** Zählt gegen das Limit: alles außer fehlgeschlagenen Backups */
const COUNTED = { OR: [{ isSuccessful: true }, { completedAt: null }] };

async function loadServer(serverId: string): Promise<ServerWithNode | null> {
  return db().server.findUnique({ where: { id: serverId }, include: { node: true } });
}

async function logBackupEvent(
  access: ServerAccess | null,
  serverId: string,
  event: ActivityEvent,
  backup: Pick<Backup, "id" | "name">,
  extra: Record<string, string | number | boolean> = {},
): Promise<void> {
  const meta = access ? await getRequestMeta() : null;
  await logActivity({
    event,
    actorId: access?.current.user.id ?? null,
    serverId,
    ip: meta?.ip ?? null,
    properties: { backupId: backup.id, name: backup.name, ...extra },
  });
  const notification = BACKUP_NOTIFICATIONS[event];
  if (notification) {
    const [server, stored] = await Promise.all([
      db().server.findUnique({ where: { id: serverId }, select: { name: true, shortId: true } }),
      db().backup.findUnique({ where: { id: backup.id }, select: { error: true } }),
    ]);
    if (server) {
      await notify(notification, {
        serverId,
        data: {
          server,
          backup: backup.name,
          ...(notification === "backup.failed" && stored?.error ? { error: stored.error } : {}),
        },
      });
    }
  }
}

/** Ereignisse im Protokoll, die zusätzlich als Benachrichtigung verschickt werden */
const BACKUP_NOTIFICATIONS: Partial<Record<ActivityEvent, NotificationEvent>> = {
  "server:backup.completed": "backup.completed",
  "server:backup.failed": "backup.failed",
  "server:backup.restore.failed": "backup.restore_failed",
};

/**
 * Gleicht offene Aufträge mit dem Daemon ab: Was er nach einer Schonfrist nicht mehr kennt, ist
 * abgebrochen (Neustart der Node, abgestürzter Daemon). Liefert die laufenden Aufträge oder null, wenn
 * die Node nicht erreichbar ist.
 */
async function reconcile(server: ServerWithNode, now: Date): Promise<DaemonBackupJob[] | null> {
  const open = await db().backup.findMany({
    where: { serverId: server.id, OR: [{ completedAt: null }, { restoringAt: { not: null } }] },
  });
  if (open.length === 0) {
    return [];
  }
  let jobs: DaemonBackupJob[];
  try {
    jobs = await listDaemonBackupJobs(daemonTarget(server.node), server.uuid, { timeoutMs: 5000 });
  } catch {
    return null;
  }
  const running = new Set(jobs.map((job) => `${job.kind}:${job.backup}`));
  const cutoff = now.getTime() - BACKUP_STALE_GRACE_MS;
  for (const backup of open) {
    if (!backup.completedAt && !running.has(`create:${backup.uuid}`) && backup.createdAt.getTime() < cutoff) {
      const updated = await db().backup.updateMany({
        where: { id: backup.id, completedAt: null },
        data: { completedAt: now, isSuccessful: false, error: ABORTED_MESSAGE },
      });
      if (updated.count > 0) {
        await logBackupEvent(null, server.id, "server:backup.failed", backup);
      }
    }
    if (
      backup.restoringAt &&
      !running.has(`restore:${backup.uuid}`) &&
      backup.restoringAt.getTime() < cutoff
    ) {
      await finishRestore(server.id, backup, false);
    }
  }
  return jobs;
}

export async function listBackups(
  access: ServerAccess,
  now: Date = new Date(),
): Promise<BackupOverview | null> {
  const server = await loadServer(access.server.id);
  if (!server) {
    return null;
  }
  const jobs = await reconcile(server, now);
  const [rows, used] = await Promise.all([
    db().backup.findMany({
      where: { serverId: server.id },
      orderBy: { createdAt: "desc" },
      include: { target: { select: { name: true, type: true } } },
    }),
    db().backup.count({ where: { serverId: server.id, ...COUNTED } }),
  ]);
  const progress = new Map((jobs ?? []).map((job) => [job.backup, { done: job.done, total: job.total }]));
  const backups = rows.map((row) => ({
    id: row.id,
    uuid: row.uuid,
    name: row.name,
    status: statusOf(row),
    error: row.error,
    bytes: row.bytes,
    checksum: row.checksum,
    locked: row.locked,
    restoring: row.restoringAt !== null,
    target: row.target ? { name: row.target.name, type: toTargetType(row.target.type) } : null,
    createdAt: row.createdAt,
    completedAt: row.completedAt,
    progress: progress.get(row.uuid) ?? null,
  }));
  return {
    backups,
    limit: server.backupLimit,
    used,
    busy: backups.some((backup) => backup.status === "running" || backup.restoring),
    daemonUnavailable: jobs === null,
  };
}

export async function getBackup(access: ServerAccess, id: string): Promise<BackupRow | null> {
  const overview = await listBackups(access);
  return overview?.backups.find((backup) => backup.id === id) ?? null;
}

function serverBlocked(server: Server): BackupError | null {
  switch (server.status) {
    case "suspended":
      return "suspended";
    case "installing":
      return "installing";
    case "importing":
      return "importing";
    case "restoring":
      return "restoring";
    case "transferring":
      return "transferring";
    default:
      return null;
  }
}

async function findBackup(serverId: string, id: string): Promise<Backup | null> {
  return db().backup.findFirst({ where: { id, serverId } });
}

/** Ein Auftrag läuft, solange ein Backup offen ist oder zurückgespielt wird. */
async function serverBusy(serverId: string): Promise<boolean> {
  const open = await db().backup.count({
    where: { serverId, OR: [{ completedAt: null }, { restoringAt: { not: null } }] },
  });
  return open > 0;
}

export interface CreateBackupInput {
  name: string;
  ignore: string[];
  /** null: Standardziel */
  targetId: string | null;
  locked?: boolean;
}

/** Startet ein Backup; beim Erreichen des Limits lehnt das Panel ab (Zeitpläne rotieren im Worker). */
export async function createBackup(
  access: ServerAccess,
  input: CreateBackupInput,
): Promise<BackupResult<{ id: string }>> {
  const server = await loadServer(access.server.id);
  if (!server) {
    return { status: "error", error: "not_found" };
  }
  const blocked = serverBlocked(server);
  if (blocked) {
    return { status: "error", error: blocked };
  }
  if (server.backupLimit <= 0) {
    return { status: "error", error: "disabled" };
  }
  await reconcile(server, new Date());
  if (await serverBusy(server.id)) {
    return { status: "error", error: "busy" };
  }
  if ((await db().backup.count({ where: { serverId: server.id, ...COUNTED } })) >= server.backupLimit) {
    return { status: "error", error: "limit" };
  }
  const target = input.targetId
    ? await db().backupTarget.findUnique({ where: { id: input.targetId } })
    : await db().backupTarget.findFirst({ where: { isDefault: true } });
  if (!target || !(await daemonBackupTarget(target.id))) {
    return { status: "error", error: "target_unavailable" };
  }
  const backup = await db().backup.create({
    data: {
      uuid: randomUUID(),
      serverId: server.id,
      targetId: target.id,
      name: input.name,
      ignoredFiles: input.ignore,
      locked: input.locked ?? false,
    },
  });
  try {
    await createDaemonBackup(daemonTarget(server.node), server.uuid, backup.uuid);
  } catch (error) {
    await db().backup.delete({ where: { id: backup.id } });
    return { status: "daemon", failure: toDaemonFailure(error) };
  }
  await logBackupEvent(access, server.id, "server:backup.created", backup, { target: target.name });
  return { status: "ok", data: { id: backup.id } };
}

/** Löscht ein Backup beim Ziel und im Panel; ein laufendes Anlegen bricht der Daemon ab. */
export async function deleteBackup(access: ServerAccess, id: string): Promise<BackupResult> {
  const server = await loadServer(access.server.id);
  const backup = server ? await findBackup(server.id, id) : null;
  if (!server || !backup) {
    return { status: "error", error: "not_found" };
  }
  if (backup.locked) {
    return { status: "error", error: "locked" };
  }
  if (backup.restoringAt) {
    return { status: "error", error: "restoring" };
  }
  try {
    await deleteDaemonBackup(daemonTarget(server.node), server.uuid, backup.uuid);
  } catch (error) {
    // Fehlgeschlagene Backups haben oft nichts beim Ziel; dann genügt es, den Eintrag zu entfernen.
    const missing = error instanceof DaemonError && error.code === "backup_missing";
    if (statusOf(backup) === "successful" && !missing) {
      return { status: "daemon", failure: toDaemonFailure(error) };
    }
  }
  await db().backup.deleteMany({ where: { id: backup.id } });
  await logBackupEvent(access, server.id, "server:backup.deleted", backup);
  return { status: "ok", data: undefined };
}

export async function setBackupLocked(
  access: ServerAccess,
  id: string,
  locked: boolean,
): Promise<BackupResult> {
  const backup = await findBackup(access.server.id, id);
  if (!backup) {
    return { status: "error", error: "not_found" };
  }
  if (backup.locked !== locked) {
    await db().backup.update({ where: { id: backup.id }, data: { locked } });
    await logBackupEvent(
      access,
      access.server.id,
      locked ? "server:backup.locked" : "server:backup.unlocked",
      backup,
    );
  }
  return { status: "ok", data: undefined };
}

/**
 * Spielt ein erfolgreiches Backup zurück. Der Server muss gestoppt sein (prüft der Daemon); bis zur
 * Meldung des Ergebnisses steht er auf „restoring“.
 */
export async function restoreBackup(
  access: ServerAccess,
  id: string,
  truncate: boolean,
): Promise<BackupResult> {
  const server = await loadServer(access.server.id);
  const backup = server ? await findBackup(server.id, id) : null;
  if (!server || !backup) {
    return { status: "error", error: "not_found" };
  }
  if (statusOf(backup) !== "successful") {
    return { status: "error", error: "not_successful" };
  }
  const blocked = serverBlocked(server);
  if (blocked) {
    return { status: "error", error: blocked };
  }
  await reconcile(server, new Date());
  if (await serverBusy(server.id)) {
    return { status: "error", error: "busy" };
  }
  const now = new Date();
  const claimed = await db().$transaction(async (tx) => {
    const updated = await tx.server.updateMany({
      where: { id: server.id, status: null },
      data: { status: "restoring" },
    });
    if (updated.count === 0) {
      return false;
    }
    await tx.backup.update({ where: { id: backup.id }, data: { restoringAt: now } });
    return true;
  });
  if (!claimed) {
    return { status: "error", error: "busy" };
  }
  try {
    await restoreDaemonBackup(daemonTarget(server.node), server.uuid, backup.uuid, truncate);
  } catch (error) {
    await db().$transaction([
      db().backup.update({ where: { id: backup.id }, data: { restoringAt: null } }),
      db().server.updateMany({ where: { id: server.id, status: "restoring" }, data: { status: null } }),
    ]);
    return { status: "daemon", failure: toDaemonFailure(error) };
  }
  await logBackupEvent(access, server.id, "server:backup.restore", backup, { truncate });
  return { status: "ok", data: undefined };
}

/** Einmal-Link zum Herunterladen direkt von der Node */
export async function backupDownloadUrl(
  access: ServerAccess,
  id: string,
): Promise<BackupResult<{ url: string }>> {
  const server = await loadServer(access.server.id);
  const backup = server ? await findBackup(server.id, id) : null;
  if (!server || !backup) {
    return { status: "error", error: "not_found" };
  }
  if (statusOf(backup) !== "successful") {
    return { status: "error", error: "not_successful" };
  }
  if (server.status === "suspended") {
    return { status: "error", error: "suspended" };
  }
  const { token } = signDaemonToken(daemonSigningKey(), {
    issuer: env().APP_URL,
    userId: access.current.user.id,
    nodeUuid: server.node.uuid,
    serverUuid: server.uuid,
    permissions: ["backup.download"],
    purpose: "backup",
    path: backup.uuid,
    lifetimeSeconds: DOWNLOAD_TOKEN_SECONDS,
  });
  const path = daemonBackupDownloadPath(server.uuid, backup.uuid);
  return {
    status: "ok",
    data: { url: `${daemonBaseUrl(server.node)}${path}?token=${encodeURIComponent(token)}` },
  };
}

// ───────────────────────────── Remote-API (Daemon → Panel) ─────────────────────────────

async function remoteBackup(nodeId: string, uuid: string) {
  return db().backup.findFirst({
    where: { uuid, server: { nodeId } },
    include: { server: { include: { node: true } }, target: true },
  });
}

/** Ziel und Ausnahmen eines Backups; "unavailable", wenn das Ziel fehlt oder nicht lesbar ist. */
export async function remoteBackupDetails(
  nodeId: string,
  uuid: string,
): Promise<RemoteBackupDetails | "not_found" | "unavailable"> {
  const backup = await remoteBackup(nodeId, uuid);
  if (!backup) {
    return "not_found";
  }
  const config = backup.target ? readTargetConfig(backup.target) : null;
  if (!config) {
    return "unavailable";
  }
  return {
    uuid: backup.uuid,
    server: backup.server.uuid,
    ignore: Array.isArray(backup.ignoredFiles)
      ? backup.ignoredFiles.filter((line) => typeof line === "string")
      : [],
    checksum: backup.checksum ?? "",
    target: toDaemonBackupTarget(config),
  };
}

/** Ergebnis eines Backups; danach greift die Aufbewahrungsregel des Ziels. */
export async function recordBackupResult(
  nodeId: string,
  uuid: string,
  result: RemoteBackupResult,
): Promise<{ serverId: string; targetId: string | null } | null> {
  const backup = await remoteBackup(nodeId, uuid);
  if (!backup) {
    return null;
  }
  await storeRefreshedTargetParams(backup.targetId, result.params);
  const updated = await db().backup.updateMany({
    where: { id: backup.id, completedAt: null },
    data: {
      completedAt: new Date(),
      isSuccessful: result.successful,
      checksum: result.successful ? (result.checksum ?? null) : null,
      bytes: BigInt(result.bytes),
      error: result.successful ? null : (result.error ?? "Unbekannter Fehler").slice(0, 500),
    },
  });
  if (updated.count > 0) {
    await logBackupEvent(
      null,
      backup.serverId,
      result.successful ? "server:backup.completed" : "server:backup.failed",
      backup,
    );
  }
  return { serverId: backup.serverId, targetId: backup.targetId };
}

async function finishRestore(serverId: string, backup: Pick<Backup, "id" | "name">, successful: boolean) {
  const [cleared] = await db().$transaction([
    db().backup.updateMany({
      where: { id: backup.id, restoringAt: { not: null } },
      data: { restoringAt: null },
    }),
    db().server.updateMany({ where: { id: serverId, status: "restoring" }, data: { status: null } }),
  ]);
  if (cleared.count > 0) {
    await logBackupEvent(
      null,
      serverId,
      successful ? "server:backup.restored" : "server:backup.restore.failed",
      backup,
    );
  }
}

export async function recordRestoreResult(
  nodeId: string,
  uuid: string,
  result: RemoteRestoreResult,
): Promise<boolean> {
  const backup = await remoteBackup(nodeId, uuid);
  if (!backup) {
    return false;
  }
  await storeRefreshedTargetParams(backup.targetId, result.params);
  await finishRestore(backup.serverId, backup, result.successful);
  return true;
}

export async function recordTargetParams(
  nodeId: string,
  uuid: string,
  params: Record<string, string>,
): Promise<boolean> {
  const backup = await remoteBackup(nodeId, uuid);
  if (!backup) {
    return false;
  }
  await storeRefreshedTargetParams(backup.targetId, params);
  return true;
}

/**
 * Aufbewahrung: löscht beim Ziel überzählige oder zu alte Backups dieses Servers (gesperrte nie, das
 * neueste erfolgreiche immer behalten).
 */
export async function applyRetention(
  serverId: string,
  targetId: string | null,
  now: Date = new Date(),
): Promise<number> {
  if (!targetId) {
    return 0;
  }
  const [target, server] = await Promise.all([
    db().backupTarget.findUnique({ where: { id: targetId } }),
    loadServer(serverId),
  ]);
  if (!target || !server || (target.retentionCount === null && target.retentionDays === null)) {
    return 0;
  }
  const backups = await db().backup.findMany({
    where: { serverId, targetId },
    select: { id: true, uuid: true, name: true, createdAt: true, locked: true, isSuccessful: true },
  });
  const prune = backupsToPrune(
    backups.map((backup) => ({ ...backup, successful: backup.isSuccessful })),
    { count: target.retentionCount, days: target.retentionDays },
    now,
  );
  let removed = 0;
  for (const id of prune) {
    const backup = backups.find((entry) => entry.id === id);
    if (!backup) {
      continue;
    }
    try {
      await deleteDaemonBackup(daemonTarget(server.node), server.uuid, backup.uuid);
    } catch (error) {
      if (!(error instanceof DaemonError && error.code === "backup_missing")) {
        console.warn("Aufbewahrung: Backup nicht gelöscht", backup.uuid, toDaemonFailure(error).message);
        continue;
      }
    }
    await db().backup.deleteMany({ where: { id: backup.id } });
    await logBackupEvent(null, serverId, "server:backup.deleted", backup, { retention: true });
    removed++;
  }
  return removed;
}
