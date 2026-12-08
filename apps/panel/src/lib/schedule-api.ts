import { z } from "zod";
import {
  backupTaskPayloadSchema,
  scheduleCronSchema,
  TASK_MAX_OFFSET_SECONDS,
  taskInputSchema,
  type TaskInput,
} from "@gsp/shared";

/** Rümpfe der Client-API für Zeitpläne und Aufgaben (/api/v1/servers/{id}/schedules) */

export const apiScheduleSchema = z.object({
  name: z.string().trim().min(1).max(191),
  cron: scheduleCronSchema,
  enabled: z.boolean().default(true),
  onlyWhenOnline: z.boolean().default(false),
});

export const apiSchedulePatchSchema = z.object({
  name: z.string().trim().min(1).max(191).optional(),
  cron: scheduleCronSchema.optional(),
  enabled: z.boolean().optional(),
  onlyWhenOnline: z.boolean().optional(),
});

/** Aufgabe: Art und Inhalt wie in taskInputSchema; beim Backup sind beide Felder optional. */
export const apiTaskSchema = z
  .union([
    taskInputSchema,
    z.object({
      action: z.literal("backup"),
      backup: backupTaskPayloadSchema.partial().default({}),
    }),
  ])
  .and(
    z.object({
      timeOffset: z.number().int().min(0).max(TASK_MAX_OFFSET_SECONDS).default(0),
      continueOnFailure: z.boolean().default(false),
    }),
  );

export function apiTaskSettings(body: z.infer<typeof apiTaskSchema>): {
  task: TaskInput;
  timeOffset: number;
  continueOnFailure: boolean;
} {
  const task: TaskInput =
    body.action === "backup"
      ? {
          action: "backup",
          backup: {
            ignore: [...new Set(body.backup.ignore ?? [])],
            targetId: body.backup.targetId ?? null,
          },
        }
      : body.action === "command"
        ? { action: "command", command: body.command }
        : { action: "power", power: body.power };
  return { task, timeOffset: body.timeOffset, continueOnFailure: body.continueOnFailure };
}
