"use server";

import type { Route } from "next";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { z } from "zod";
import {
  parseBackupIgnore,
  scheduleCronSchema,
  TASK_ACTIONS,
  taskInputSchema,
  taskOffsetSchema,
  type ServerPermission,
} from "@gsp/shared";
import { formBoolean, formString, type ActionState } from "@/lib/action-state";
import { canServer, requireServerAccess, type ServerAccess } from "@/server/auth/server-access";
import {
  createSchedule,
  createTask,
  deleteSchedule,
  deleteTask,
  moveTask,
  triggerSchedule,
  updateSchedule,
  updateTask,
  type ScheduleError,
  type ScheduleResult,
  type TaskSettings,
} from "@/server/services/schedules";
import { parseInput, zodFieldErrors } from "@/server/validation";

const scheduleSchema = z
  .object({
    name: z.string().trim().min(1).max(191),
    enabled: z.boolean(),
    onlyWhenOnline: z.boolean(),
  })
  .and(scheduleCronSchema);

async function access(formData: FormData, permission: ServerPermission): Promise<ServerAccess | null> {
  const result = await requireServerAccess(formString(formData, "shortId"));
  return canServer(result, permission) ? result : null;
}

async function errorState(error: ScheduleError | "forbidden"): Promise<ActionState> {
  const t = await getTranslations("servers.schedules.errors");
  return { status: "error", message: t(error) };
}

async function resultState(result: ScheduleResult<unknown>, success: string): Promise<ActionState> {
  return result.status === "ok" ? { status: "success", message: success } : errorState(result.error);
}

function refresh(current: ServerAccess) {
  revalidatePath(`/servers/${current.server.shortId}/schedules` as Route, "layout");
}

async function readSchedule(formData: FormData) {
  return parseInput(scheduleSchema, {
    name: formString(formData, "name"),
    enabled: formBoolean(formData, "enabled"),
    onlyWhenOnline: formBoolean(formData, "onlyWhenOnline"),
    minute: formString(formData, "minute"),
    hour: formString(formData, "hour"),
    dayOfMonth: formString(formData, "dayOfMonth"),
    month: formString(formData, "month"),
    dayOfWeek: formString(formData, "dayOfWeek"),
  });
}

export async function createScheduleAction(_state: ActionState, formData: FormData): Promise<ActionState> {
  const current = await access(formData, "schedule.create");
  if (!current) {
    return errorState("forbidden");
  }
  const parsed = await readSchedule(formData);
  if (!parsed.ok) {
    return parsed.state;
  }
  const { name, enabled, onlyWhenOnline, ...cron } = parsed.data;
  const result = await createSchedule(current, { name, enabled, onlyWhenOnline, cron });
  if (result.status !== "ok") {
    return errorState(result.error);
  }
  refresh(current);
  redirect(`/servers/${current.server.shortId}/schedules/${result.data.id}` as Route);
}

export async function updateScheduleAction(_state: ActionState, formData: FormData): Promise<ActionState> {
  const current = await access(formData, "schedule.update");
  if (!current) {
    return errorState("forbidden");
  }
  const parsed = await readSchedule(formData);
  if (!parsed.ok) {
    return parsed.state;
  }
  const { name, enabled, onlyWhenOnline, ...cron } = parsed.data;
  const result = await updateSchedule(current, formString(formData, "id"), {
    name,
    enabled,
    onlyWhenOnline,
    cron,
  });
  refresh(current);
  const t = await getTranslations("servers.schedules");
  return resultState(result, t("saved"));
}

export async function deleteScheduleAction(_state: ActionState, formData: FormData): Promise<ActionState> {
  const current = await access(formData, "schedule.delete");
  if (!current) {
    return errorState("forbidden");
  }
  const result = await deleteSchedule(current, formString(formData, "id"));
  if (result.status !== "ok") {
    return errorState(result.error);
  }
  refresh(current);
  redirect(`/servers/${current.server.shortId}/schedules` as Route);
}

export async function triggerScheduleAction(_state: ActionState, formData: FormData): Promise<ActionState> {
  const current = await access(formData, "schedule.update");
  if (!current) {
    return errorState("forbidden");
  }
  const result = await triggerSchedule(current, formString(formData, "id"));
  refresh(current);
  const t = await getTranslations("servers.schedules");
  return resultState(result, t("triggered"));
}

const taskActionSchema = z.enum(TASK_ACTIONS);

/** Liest eine Aufgabe aus dem Formular; Fehler erscheinen an den Feldern des Dialogs. */
async function readTask(
  formData: FormData,
): Promise<{ ok: true; settings: TaskSettings } | { ok: false; state: ActionState }> {
  const action = taskActionSchema.safeParse(formString(formData, "action"));
  if (!action.success) {
    const t = await getTranslations("validation");
    return { ok: false, state: { status: "error", fieldErrors: { action: t("required") } } };
  }
  let candidate: unknown;
  switch (action.data) {
    case "command":
      candidate = { action: "command", command: formString(formData, "command") };
      break;
    case "power":
      candidate = { action: "power", power: formString(formData, "power") };
      break;
    case "backup": {
      const ignore = parseBackupIgnore(formString(formData, "ignore"));
      if (!ignore) {
        const t = await getTranslations("servers.backups.errors");
        return { ok: false, state: { status: "error", fieldErrors: { ignore: t("ignore") } } };
      }
      const targetId = formString(formData, "targetId");
      candidate = {
        action: "backup",
        backup: { ignore, targetId: targetId === "" || targetId === "default" ? null : targetId },
      };
      break;
    }
  }
  const task = taskInputSchema.safeParse(candidate);
  const offset = taskOffsetSchema.safeParse(formString(formData, "timeOffset") || "0");
  if (!task.success || !offset.success) {
    const fieldErrors = {
      ...(task.success ? {} : await zodFieldErrors(task.error)),
      ...(offset.success ? {} : { timeOffset: (await zodFieldErrors(offset.error))._form ?? "" }),
    };
    // Pfade wie "backup.targetId" auf die Formularfelder abbilden
    const mapped: Record<string, string> = {};
    for (const [key, value] of Object.entries(fieldErrors)) {
      mapped[key.replace(/^backup\./, "").replace(/\.\d+$/, "")] = value;
    }
    return { ok: false, state: { status: "error", fieldErrors: mapped } };
  }
  return {
    ok: true,
    settings: {
      task: task.data,
      timeOffset: offset.data,
      continueOnFailure: formBoolean(formData, "continueOnFailure"),
    },
  };
}

export async function saveTaskAction(_state: ActionState, formData: FormData): Promise<ActionState> {
  const current = await access(formData, "schedule.update");
  if (!current) {
    return errorState("forbidden");
  }
  const read = await readTask(formData);
  if (!read.ok) {
    return read.state;
  }
  const scheduleId = formString(formData, "scheduleId");
  const taskId = formString(formData, "taskId");
  const result = taskId
    ? await updateTask(current, scheduleId, taskId, read.settings)
    : await createTask(current, scheduleId, read.settings);
  refresh(current);
  const t = await getTranslations("servers.schedules");
  return resultState(result, taskId ? t("taskSaved") : t("taskCreated"));
}

export async function deleteTaskAction(_state: ActionState, formData: FormData): Promise<ActionState> {
  const current = await access(formData, "schedule.update");
  if (!current) {
    return errorState("forbidden");
  }
  const result = await deleteTask(
    current,
    formString(formData, "scheduleId"),
    formString(formData, "taskId"),
  );
  refresh(current);
  const t = await getTranslations("servers.schedules");
  return resultState(result, t("taskDeleted"));
}

export async function moveTaskAction(_state: ActionState, formData: FormData): Promise<ActionState> {
  const current = await access(formData, "schedule.update");
  if (!current) {
    return errorState("forbidden");
  }
  const direction = formString(formData, "direction") === "up" ? "up" : "down";
  const result = await moveTask(
    current,
    formString(formData, "scheduleId"),
    formString(formData, "taskId"),
    direction,
  );
  refresh(current);
  return resultState(result, "");
}
