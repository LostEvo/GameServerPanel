import "server-only";
import type { Prisma, Schedule, Task } from "@gsp/db";
import {
  decodeTask,
  encodeTaskPayload,
  nextScheduleRun,
  SCHEDULES_PER_SERVER,
  TASKS_PER_SCHEDULE,
  type ScheduleCron,
  type ScheduleRunStatus,
  type ServerPermission,
  type TaskAction,
  type TaskInput,
} from "@gsp/shared";
import { POWER_PERMISSIONS } from "@/lib/server-state";
import { logActivity, type ActivityEvent } from "../activity";
import { canServer, type ServerAccess } from "../auth/server-access";
import { db } from "../db";
import { getRequestMeta } from "../request";

export interface ScheduleInput {
  name: string;
  cron: ScheduleCron;
  enabled: boolean;
  onlyWhenOnline: boolean;
}

export interface TaskSettings {
  task: TaskInput;
  /** Wartezeit in Sekunden vor der Aufgabe */
  timeOffset: number;
  continueOnFailure: boolean;
}

export interface TaskRow {
  id: string;
  sequence: number;
  action: TaskAction;
  /** null: gespeicherter Inhalt nicht lesbar */
  task: TaskInput | null;
  timeOffset: number;
  continueOnFailure: boolean;
}

export interface ScheduleRow {
  id: string;
  name: string;
  cron: ScheduleCron;
  enabled: boolean;
  onlyWhenOnline: boolean;
  processing: boolean;
  /** „Jetzt ausführen“ ist angefordert, der Worker hat noch nicht begonnen */
  runRequested: boolean;
  lastRunAt: Date | null;
  lastRunStatus: ScheduleRunStatus | null;
  lastRunError: string | null;
  nextRunAt: Date | null;
  taskCount: number;
  createdAt: Date;
}

export interface ScheduleDetail extends ScheduleRow {
  tasks: TaskRow[];
}

export type ScheduleError =
  "not_found" | "limit" | "task_limit" | "processing" | "no_tasks" | "task_forbidden" | "target_not_found";

export type ScheduleResult<T = undefined> =
  { status: "ok"; data: T } | { status: "error"; error: ScheduleError };

const ACTION_FROM_DB: Record<Task["action"], TaskAction> = {
  COMMAND: "command",
  POWER: "power",
  BACKUP: "backup",
};
const ACTION_TO_DB: Record<TaskAction, Task["action"]> = {
  command: "COMMAND",
  power: "POWER",
  backup: "BACKUP",
};

function isRunStatus(value: string | null): value is ScheduleRunStatus {
  return value === "ok" || value === "failed" || value === "skipped";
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

function cronColumns(cron: ScheduleCron) {
  return {
    cronMinute: cron.minute,
    cronHour: cron.hour,
    cronDayOfMonth: cron.dayOfMonth,
    cronMonth: cron.month,
    cronDayOfWeek: cron.dayOfWeek,
  };
}

function toRow(schedule: Schedule, taskCount: number): ScheduleRow {
  return {
    id: schedule.id,
    name: schedule.name,
    cron: cronOf(schedule),
    enabled: schedule.enabled,
    onlyWhenOnline: schedule.onlyWhenOnline,
    processing: schedule.isProcessing,
    runRequested: schedule.runRequestedAt !== null,
    lastRunAt: schedule.lastRunAt,
    lastRunStatus: isRunStatus(schedule.lastRunStatus) ? schedule.lastRunStatus : null,
    lastRunError: schedule.lastRunError,
    nextRunAt: schedule.enabled ? schedule.nextRunAt : null,
    taskCount,
    createdAt: schedule.createdAt,
  };
}

function toTaskRow(task: Task): TaskRow {
  const action = ACTION_FROM_DB[task.action];
  return {
    id: task.id,
    sequence: task.sequence,
    action,
    task: decodeTask(action, task.payload),
    timeOffset: task.timeOffset,
    continueOnFailure: task.continueOnFailure,
  };
}

/** Recht, das eine Aufgabe braucht: Wer sie anlegt, muss die Aktion auch selbst ausführen dürfen. */
export function taskPermission(task: TaskInput): ServerPermission {
  switch (task.action) {
    case "command":
      return "control.console.write";
    case "power":
      return POWER_PERMISSIONS[task.power];
    case "backup":
      return "backup.create";
  }
}

async function logScheduleEvent(
  access: ServerAccess,
  event: ActivityEvent,
  properties: Prisma.InputJsonObject,
): Promise<void> {
  const meta = await getRequestMeta();
  await logActivity({
    event,
    actorId: access.current.user.id,
    serverId: access.server.id,
    ip: meta.ip,
    properties,
  });
}

export async function listSchedules(access: ServerAccess): Promise<ScheduleRow[]> {
  const rows = await db().schedule.findMany({
    where: { serverId: access.server.id },
    orderBy: [{ createdAt: "asc" }],
    include: { _count: { select: { tasks: true } } },
  });
  return rows.map((row) => toRow(row, row._count.tasks));
}

export async function getSchedule(access: ServerAccess, id: string): Promise<ScheduleDetail | null> {
  const row = await db().schedule.findFirst({
    where: { id, serverId: access.server.id },
    include: { tasks: { orderBy: { sequence: "asc" } } },
  });
  if (!row) {
    return null;
  }
  return { ...toRow(row, row.tasks.length), tasks: row.tasks.map(toTaskRow) };
}

async function findSchedule(access: ServerAccess, id: string): Promise<Schedule | null> {
  return db().schedule.findFirst({ where: { id, serverId: access.server.id } });
}

export async function createSchedule(
  access: ServerAccess,
  input: ScheduleInput,
  now: Date = new Date(),
): Promise<ScheduleResult<{ id: string }>> {
  const count = await db().schedule.count({ where: { serverId: access.server.id } });
  if (count >= SCHEDULES_PER_SERVER) {
    return { status: "error", error: "limit" };
  }
  const schedule = await db().schedule.create({
    data: {
      serverId: access.server.id,
      name: input.name,
      ...cronColumns(input.cron),
      enabled: input.enabled,
      onlyWhenOnline: input.onlyWhenOnline,
      nextRunAt: input.enabled ? nextScheduleRun(input.cron, now) : null,
    },
  });
  await logScheduleEvent(access, "server:schedule.created", { scheduleId: schedule.id, name: schedule.name });
  return { status: "ok", data: { id: schedule.id } };
}

export async function updateSchedule(
  access: ServerAccess,
  id: string,
  input: ScheduleInput,
  now: Date = new Date(),
): Promise<ScheduleResult> {
  const schedule = await findSchedule(access, id);
  if (!schedule) {
    return { status: "error", error: "not_found" };
  }
  await db().schedule.update({
    where: { id: schedule.id },
    data: {
      name: input.name,
      ...cronColumns(input.cron),
      enabled: input.enabled,
      onlyWhenOnline: input.onlyWhenOnline,
      nextRunAt: input.enabled ? nextScheduleRun(input.cron, now) : null,
    },
  });
  await logScheduleEvent(access, "server:schedule.updated", { scheduleId: schedule.id, name: input.name });
  return { status: "ok", data: undefined };
}

/** Löscht einen Zeitplan; ein laufender Durchgang endet nach der aktuellen Aufgabe von selbst. */
export async function deleteSchedule(access: ServerAccess, id: string): Promise<ScheduleResult> {
  const schedule = await findSchedule(access, id);
  if (!schedule) {
    return { status: "error", error: "not_found" };
  }
  await db().schedule.deleteMany({ where: { id: schedule.id } });
  await logScheduleEvent(access, "server:schedule.deleted", { scheduleId: schedule.id, name: schedule.name });
  return { status: "ok", data: undefined };
}

/**
 * „Jetzt ausführen“: Der Worker startet den Zeitplan beim nächsten Takt (wenige Sekunden), auch wenn er
 * deaktiviert ist. Alle Aufgaben muss der Auslösende selbst ausführen dürfen.
 */
export async function triggerSchedule(
  access: ServerAccess,
  id: string,
  now: Date = new Date(),
): Promise<ScheduleResult> {
  const schedule = await db().schedule.findFirst({
    where: { id, serverId: access.server.id },
    include: { tasks: true },
  });
  if (!schedule) {
    return { status: "error", error: "not_found" };
  }
  if (schedule.isProcessing || schedule.runRequestedAt) {
    return { status: "error", error: "processing" };
  }
  if (schedule.tasks.length === 0) {
    return { status: "error", error: "no_tasks" };
  }
  for (const task of schedule.tasks) {
    const decoded = decodeTask(ACTION_FROM_DB[task.action], task.payload);
    if (decoded && !canServer(access, taskPermission(decoded))) {
      return { status: "error", error: "task_forbidden" };
    }
  }
  const updated = await db().schedule.updateMany({
    where: { id: schedule.id, isProcessing: false, runRequestedAt: null },
    data: { runRequestedAt: now },
  });
  if (updated.count === 0) {
    return { status: "error", error: "processing" };
  }
  await logScheduleEvent(access, "server:schedule.triggered", {
    scheduleId: schedule.id,
    name: schedule.name,
  });
  return { status: "ok", data: undefined };
}

async function checkTask(access: ServerAccess, settings: TaskSettings): Promise<ScheduleError | null> {
  if (!canServer(access, taskPermission(settings.task))) {
    return "task_forbidden";
  }
  if (settings.task.action === "backup" && settings.task.backup.targetId) {
    const target = await db().backupTarget.findUnique({
      where: { id: settings.task.backup.targetId },
      select: { id: true },
    });
    if (!target) {
      return "target_not_found";
    }
  }
  return null;
}

function taskColumns(settings: TaskSettings) {
  return {
    action: ACTION_TO_DB[settings.task.action],
    payload: encodeTaskPayload(settings.task),
    timeOffset: settings.timeOffset,
    continueOnFailure: settings.continueOnFailure,
  };
}

export async function createTask(
  access: ServerAccess,
  scheduleId: string,
  settings: TaskSettings,
): Promise<ScheduleResult<{ id: string }>> {
  const schedule = await findSchedule(access, scheduleId);
  if (!schedule) {
    return { status: "error", error: "not_found" };
  }
  const problem = await checkTask(access, settings);
  if (problem) {
    return { status: "error", error: problem };
  }
  const result = await db().$transaction(async (tx) => {
    const tasks = await tx.task.findMany({ where: { scheduleId: schedule.id }, select: { sequence: true } });
    if (tasks.length >= TASKS_PER_SCHEDULE) {
      return null;
    }
    const sequence = tasks.reduce((max, task) => Math.max(max, task.sequence + 1), 0);
    return tx.task.create({ data: { scheduleId: schedule.id, sequence, ...taskColumns(settings) } });
  });
  if (!result) {
    return { status: "error", error: "task_limit" };
  }
  await logScheduleEvent(access, "server:schedule.task.created", {
    scheduleId: schedule.id,
    name: schedule.name,
    taskId: result.id,
    action: settings.task.action,
  });
  return { status: "ok", data: { id: result.id } };
}

async function findTask(access: ServerAccess, scheduleId: string, taskId: string) {
  return db().task.findFirst({
    where: { id: taskId, scheduleId, schedule: { serverId: access.server.id } },
    include: { schedule: true },
  });
}

/** Ändert eine Aufgabe; wer die bisherige Aktion nicht ausführen darf, darf sie auch nicht ersetzen. */
export async function updateTask(
  access: ServerAccess,
  scheduleId: string,
  taskId: string,
  settings: TaskSettings,
): Promise<ScheduleResult> {
  const task = await findTask(access, scheduleId, taskId);
  if (!task) {
    return { status: "error", error: "not_found" };
  }
  const previous = decodeTask(ACTION_FROM_DB[task.action], task.payload);
  if (previous && !canServer(access, taskPermission(previous))) {
    return { status: "error", error: "task_forbidden" };
  }
  const problem = await checkTask(access, settings);
  if (problem) {
    return { status: "error", error: problem };
  }
  await db().task.update({ where: { id: task.id }, data: taskColumns(settings) });
  await logScheduleEvent(access, "server:schedule.task.updated", {
    scheduleId: task.scheduleId,
    name: task.schedule.name,
    taskId: task.id,
    action: settings.task.action,
  });
  return { status: "ok", data: undefined };
}

/** Löscht eine Aufgabe und schließt die Lücke in der Reihenfolge. */
export async function deleteTask(
  access: ServerAccess,
  scheduleId: string,
  taskId: string,
): Promise<ScheduleResult> {
  const task = await findTask(access, scheduleId, taskId);
  if (!task) {
    return { status: "error", error: "not_found" };
  }
  await db().$transaction(async (tx) => {
    await tx.task.delete({ where: { id: task.id } });
    const rest = await tx.task.findMany({
      where: { scheduleId: task.scheduleId },
      orderBy: { sequence: "asc" },
    });
    for (const [index, entry] of rest.entries()) {
      if (entry.sequence !== index) {
        await tx.task.update({ where: { id: entry.id }, data: { sequence: index } });
      }
    }
  });
  await logScheduleEvent(access, "server:schedule.task.deleted", {
    scheduleId: task.scheduleId,
    name: task.schedule.name,
    taskId: task.id,
    action: ACTION_FROM_DB[task.action],
  });
  return { status: "ok", data: undefined };
}

/** Tauscht eine Aufgabe mit ihrer Nachbarin; am Rand passiert nichts. */
export async function moveTask(
  access: ServerAccess,
  scheduleId: string,
  taskId: string,
  direction: "up" | "down",
): Promise<ScheduleResult> {
  const task = await findTask(access, scheduleId, taskId);
  if (!task) {
    return { status: "error", error: "not_found" };
  }
  await db().$transaction(async (tx) => {
    const neighbour = await tx.task.findFirst({
      where: {
        scheduleId: task.scheduleId,
        sequence: direction === "up" ? { lt: task.sequence } : { gt: task.sequence },
      },
      orderBy: { sequence: direction === "up" ? "desc" : "asc" },
    });
    if (!neighbour) {
      return;
    }
    // Eindeutige Reihenfolge je Zeitplan: über einen freien Platz tauschen
    await tx.task.update({ where: { id: task.id }, data: { sequence: -1 } });
    await tx.task.update({ where: { id: neighbour.id }, data: { sequence: task.sequence } });
    await tx.task.update({ where: { id: task.id }, data: { sequence: neighbour.sequence } });
  });
  return { status: "ok", data: undefined };
}
