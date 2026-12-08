import { randomUUID } from "node:crypto";
import type { DatabaseClient, Node, Prisma, Schedule, Server, Task } from "@gsp/db";
import {
  backupTargetReady,
  decodeTask,
  nextScheduleRun,
  oldestRotatable,
  SCHEDULE_TIME_ZONE,
  TASK_MAX_OFFSET_SECONDS,
  type BackupTaskPayload,
  type ScheduleCron,
  type ScheduleRunStatus,
  type TaskAction,
} from "@gsp/shared";
import {
  createDaemonBackup,
  DaemonError,
  decodeBackupTargetConfig,
  decryptSecret,
  deleteDaemonBackup,
  fetchDaemonServer,
  powerDaemonServer,
  sendDaemonCommand,
  type DaemonRequestOptions,
  type DaemonTarget,
} from "@gsp/shared/server";

/**
 * Zeitpläne: Ein Takt (alle paar Sekunden) beansprucht fällige Zeitpläne und reicht sie als einzelne
 * Ausführungen weiter. Eine Ausführung arbeitet die Aufgaben der Reihe nach ab und berechnet danach den
 * nächsten Termin. isProcessing verhindert doppelte Läufe, auch mit mehreren Workern.
 */

/**
 * Eine laufende Ausführung meldet sich vor jeder Aufgabe (processingAt). Bleibt das länger aus als die
 * längste Wartezeit plus Puffer, ist der Worker gestorben und der Zeitplan wird wieder freigegeben.
 */
export const SCHEDULE_STALE_MS = (TASK_MAX_OFFSET_SECONDS + 10 * 60) * 1000;
const CLAIM_BATCH = 100;
const ERROR_MAX_LENGTH = 500;
/** Kein Grund, einen Lauf zu beginnen: Server gesperrt oder mitten in einer Installation */
const BLOCKED_STATUSES = new Set(["installing", "suspended", "restoring", "transferring", "importing"]);

export interface ClaimedSchedule {
  scheduleId: string;
  /** Über „Jetzt ausführen“ angestoßen */
  manual: boolean;
}

function cronOf(schedule: Schedule): ScheduleCron {
  return {
    minute: schedule.cronMinute,
    hour: schedule.cronHour,
    dayOfMonth: schedule.cronDayOfMonth,
    month: schedule.cronMonth,
    dayOfWeek: schedule.cronDayOfWeek,
  };
}

/** Nächster Termin eines aktiven Zeitplans; inaktive haben keinen. */
export function nextRunFor(schedule: Schedule, after: Date): Date | null {
  return schedule.enabled ? nextScheduleRun(cronOf(schedule), after) : null;
}

/**
 * Gibt hängende Läufe frei, ergänzt fehlende Termine und beansprucht fällige Zeitpläne. Jeder
 * beanspruchte Zeitplan muss danach mit runSchedule ausgeführt werden.
 */
export async function claimDueSchedules(
  db: DatabaseClient,
  now: Date = new Date(),
): Promise<ClaimedSchedule[]> {
  await db.schedule.updateMany({
    where: {
      isProcessing: true,
      OR: [{ processingAt: null }, { processingAt: { lt: new Date(now.getTime() - SCHEDULE_STALE_MS) } }],
    },
    data: { isProcessing: false, processingAt: null },
  });

  const unplanned = await db.schedule.findMany({
    where: { enabled: true, nextRunAt: null },
    take: CLAIM_BATCH,
  });
  for (const schedule of unplanned) {
    await db.schedule.updateMany({
      where: { id: schedule.id, nextRunAt: null },
      data: { nextRunAt: nextRunFor(schedule, now) },
    });
  }

  const due = await db.schedule.findMany({
    where: {
      isProcessing: false,
      OR: [{ enabled: true, nextRunAt: { lte: now } }, { runRequestedAt: { not: null } }],
    },
    orderBy: { nextRunAt: "asc" },
    select: { id: true, runRequestedAt: true },
    take: CLAIM_BATCH,
  });
  const claimed: ClaimedSchedule[] = [];
  for (const schedule of due) {
    // Bedingtes Update: Nur einer von mehreren Workern gewinnt.
    const result = await db.schedule.updateMany({
      where: { id: schedule.id, isProcessing: false },
      data: { isProcessing: true, processingAt: now, runRequestedAt: null },
    });
    if (result.count === 1) {
      claimed.push({ scheduleId: schedule.id, manual: schedule.runRequestedAt !== null });
    }
  }
  return claimed;
}

export interface RunScheduleOptions {
  /** Wartet vor einer Aufgabe; im Test ersetzt */
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  /** Bricht Wartezeiten ab, wenn der Worker beendet wird */
  signal?: AbortSignal;
  daemon?: DaemonRequestOptions;
  clock?: () => Date;
}

export interface TaskOutcome {
  taskId: string;
  sequence: number;
  ok: boolean;
  error?: string;
}

export interface ScheduleRunResult {
  scheduleId: string;
  status: ScheduleRunStatus | "missing";
  error: string | null;
  tasks: TaskOutcome[];
}

class TaskFailure extends Error {}

class AbortedError extends Error {
  constructor() {
    super("Der Worker wurde beendet.");
  }
}

export function abortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(new AbortedError());
  }
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    function onAbort() {
      clearTimeout(timer);
      reject(new AbortedError());
    }
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function truncate(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

function describeError(error: unknown): string {
  if (error instanceof DaemonError) {
    return error.code ? `${error.message} (${error.code})` : error.message;
  }
  return error instanceof Error ? error.message : String(error);
}

type ServerWithNode = Server & { node: Node };

interface RunContext {
  db: DatabaseClient;
  appKey: Buffer;
  schedule: Schedule;
  server: ServerWithNode;
  target: DaemonTarget;
  daemon: DaemonRequestOptions;
  now: () => Date;
}

function daemonTargetOf(node: Node, appKey: Buffer): DaemonTarget {
  return {
    scheme: node.scheme,
    fqdn: node.fqdn,
    daemonPort: node.daemonPort,
    tokenId: node.tokenId,
    token: decryptSecret(node.token, appKey),
  };
}

async function logActivity(
  db: DatabaseClient,
  serverId: string,
  event: string,
  properties: Prisma.InputJsonObject,
): Promise<void> {
  await db.activityLog.create({ data: { event, serverId, actorId: null, properties } });
}

const ACTIONS: Record<Task["action"], TaskAction> = { COMMAND: "command", POWER: "power", BACKUP: "backup" };

/** Name eines Backups aus einem Zeitplan: Zeitplan und Zeitpunkt in der Zeitzone der Zeitpläne */
export function scheduledBackupName(scheduleName: string, at: Date): string {
  const stamp = new Intl.DateTimeFormat("de-DE", {
    timeZone: SCHEDULE_TIME_ZONE,
    dateStyle: "short",
    timeStyle: "short",
  }).format(at);
  return `${truncate(scheduleName, 160)} – ${stamp}`;
}

/** Zählt gegen das Limit: alles außer fehlgeschlagenen Backups */
const COUNTED = { OR: [{ isSuccessful: true }, { completedAt: null }] };

/**
 * Legt ein Backup an wie das Panel, rotiert aber am Limit: das älteste freie, erfolgreiche Backup weicht.
 */
async function runBackupTask(context: RunContext, payload: BackupTaskPayload): Promise<void> {
  const { db, server, schedule } = context;
  if (server.backupLimit <= 0) {
    throw new TaskFailure("Backups sind für diesen Server deaktiviert.");
  }
  const open = await db.backup.count({
    where: { serverId: server.id, OR: [{ completedAt: null }, { restoringAt: { not: null } }] },
  });
  if (open > 0) {
    throw new TaskFailure("Es läuft bereits ein Backup-Auftrag.");
  }

  const target = payload.targetId
    ? await db.backupTarget.findUnique({ where: { id: payload.targetId } })
    : await db.backupTarget.findFirst({ where: { isDefault: true } });
  const config = target ? decodeBackupTargetConfig(target, context.appKey) : null;
  if (!target || !config || !backupTargetReady(config)) {
    throw new TaskFailure("Das Backup-Ziel ist nicht verfügbar.");
  }

  for (;;) {
    const counted = await db.backup.findMany({
      where: { serverId: server.id, ...COUNTED },
      select: { id: true, uuid: true, name: true, createdAt: true, locked: true, isSuccessful: true },
    });
    if (counted.length < server.backupLimit) {
      break;
    }
    const oldestId = oldestRotatable(counted.map((row) => ({ ...row, successful: row.isSuccessful })));
    const oldest = counted.find((row) => row.id === oldestId);
    if (!oldest) {
      throw new TaskFailure("Backup-Limit erreicht und alle vorhandenen Backups sind gesperrt.");
    }
    try {
      await deleteDaemonBackup(context.target, server.uuid, oldest.uuid, context.daemon);
    } catch (error) {
      if (!(error instanceof DaemonError && error.code === "backup_missing")) {
        throw error;
      }
    }
    await db.backup.deleteMany({ where: { id: oldest.id } });
    await logActivity(db, server.id, "server:backup.deleted", {
      backupId: oldest.id,
      name: oldest.name,
      rotated: true,
      scheduleId: schedule.id,
    });
  }

  const backup = await db.backup.create({
    data: {
      uuid: randomUUID(),
      serverId: server.id,
      targetId: target.id,
      name: scheduledBackupName(schedule.name, context.now()),
      ignoredFiles: payload.ignore,
      locked: false,
    },
  });
  try {
    await createDaemonBackup(context.target, server.uuid, backup.uuid, context.daemon);
  } catch (error) {
    await db.backup.deleteMany({ where: { id: backup.id } });
    throw error;
  }
  await logActivity(db, server.id, "server:backup.created", {
    backupId: backup.id,
    name: backup.name,
    target: target.name,
    scheduleId: schedule.id,
  });
}

async function runTask(context: RunContext, task: Task): Promise<void> {
  const decoded = decodeTask(ACTIONS[task.action], task.payload);
  if (!decoded) {
    throw new TaskFailure("Die Aufgabe ist ungültig gespeichert.");
  }
  switch (decoded.action) {
    case "command":
      await sendDaemonCommand(context.target, context.server.uuid, decoded.command, context.daemon);
      return;
    case "power":
      await powerDaemonServer(context.target, context.server.uuid, decoded.power, context.daemon);
      return;
    case "backup":
      await runBackupTask(context, decoded.backup);
      return;
  }
}

/** Warum ein Lauf gar nicht erst beginnt; null, wenn er laufen darf */
async function skipReason(context: RunContext): Promise<string | null> {
  const { server, schedule } = context;
  if (server.status && BLOCKED_STATUSES.has(server.status)) {
    return `Server ist im Zustand „${server.status}“.`;
  }
  if (schedule.onlyWhenOnline) {
    const state = await fetchDaemonServer(context.target, server.uuid, context.daemon);
    if (state.state !== "running") {
      return "Server ist nicht online.";
    }
  }
  return null;
}

/**
 * Führt einen beanspruchten Zeitplan aus und gibt ihn danach frei. Fehler einer Aufgabe beenden den Lauf,
 * außer die Aufgabe erlaubt das Weitermachen.
 */
export async function runSchedule(
  db: DatabaseClient,
  appKey: Buffer,
  scheduleId: string,
  options: RunScheduleOptions = {},
): Promise<ScheduleRunResult> {
  const sleep = options.sleep ?? abortableSleep;
  const now = options.clock ?? (() => new Date());
  const startedAt = now();
  const schedule = await db.schedule.findUnique({
    where: { id: scheduleId },
    include: { tasks: { orderBy: { sequence: "asc" } }, server: { include: { node: true } } },
  });
  if (!schedule) {
    return { scheduleId, status: "missing", error: null, tasks: [] };
  }

  const outcomes: TaskOutcome[] = [];
  let status: ScheduleRunStatus = "ok";
  let runError: string | null = null;
  try {
    const context: RunContext = {
      db,
      appKey,
      schedule,
      server: schedule.server,
      target: daemonTargetOf(schedule.server.node, appKey),
      daemon: options.daemon ?? {},
      now,
    };
    const reason = await skipReason(context);
    if (reason) {
      status = "skipped";
      runError = reason;
    } else {
      for (const task of schedule.tasks) {
        if (task.timeOffset > 0) {
          await sleep(task.timeOffset * 1000, options.signal);
        }
        await db.schedule.updateMany({ where: { id: schedule.id }, data: { processingAt: now() } });
        try {
          await runTask(context, task);
          outcomes.push({ taskId: task.id, sequence: task.sequence, ok: true });
        } catch (error) {
          const message = describeError(error);
          outcomes.push({ taskId: task.id, sequence: task.sequence, ok: false, error: message });
          status = "failed";
          runError ??= `Aufgabe ${task.sequence + 1}: ${message}`;
          if (!task.continueOnFailure) {
            break;
          }
        }
      }
    }
  } catch (error) {
    status = "failed";
    runError = describeError(error);
  }

  const finishedAt = now();
  // Den Zeitplan neu lesen: Er kann während des Laufs geändert, deaktiviert oder gelöscht worden sein.
  const current = await db.schedule.findUnique({ where: { id: schedule.id } });
  if (!current) {
    return { scheduleId, status: "missing", error: runError, tasks: outcomes };
  }
  await db.schedule.update({
    where: { id: schedule.id },
    data: {
      isProcessing: false,
      processingAt: null,
      lastRunAt: startedAt,
      lastRunStatus: status,
      lastRunError: runError ? truncate(runError, ERROR_MAX_LENGTH) : null,
      nextRunAt: nextRunFor(current, finishedAt),
    },
  });
  if (status === "failed") {
    await logActivity(db, schedule.serverId, "server:schedule.failed", {
      scheduleId: schedule.id,
      name: schedule.name,
      error: truncate(runError ?? "", ERROR_MAX_LENGTH),
    });
  }
  return { scheduleId, status, error: runError, tasks: outcomes };
}
