import "server-only";
import type { TaskInput } from "@gsp/shared";
import type { ScheduleDetail, ScheduleRow, TaskRow } from "./services/schedules";

/** Darstellung eines Zeitplans in der Client-API */
export function apiSchedule(schedule: ScheduleRow) {
  return {
    id: schedule.id,
    name: schedule.name,
    cron: schedule.cron,
    enabled: schedule.enabled,
    onlyWhenOnline: schedule.onlyWhenOnline,
    processing: schedule.processing || schedule.runRequested,
    lastRunAt: schedule.lastRunAt?.toISOString() ?? null,
    lastRunStatus: schedule.lastRunStatus,
    lastRunError: schedule.lastRunError,
    nextRunAt: schedule.nextRunAt?.toISOString() ?? null,
    taskCount: schedule.taskCount,
    createdAt: schedule.createdAt.toISOString(),
  };
}

function apiTaskBody(task: TaskInput | null) {
  if (!task) {
    return { action: null };
  }
  switch (task.action) {
    case "command":
      return { action: task.action, command: task.command };
    case "power":
      return { action: task.action, power: task.power };
    case "backup":
      return { action: task.action, backup: task.backup };
  }
}

export function apiTask(task: TaskRow) {
  return {
    id: task.id,
    sequence: task.sequence,
    ...apiTaskBody(task.task),
    timeOffset: task.timeOffset,
    continueOnFailure: task.continueOnFailure,
  };
}

export function apiScheduleDetail(schedule: ScheduleDetail) {
  return { ...apiSchedule(schedule), tasks: schedule.tasks.map(apiTask) };
}
