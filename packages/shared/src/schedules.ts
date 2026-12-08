import { CronExpressionParser } from "cron-parser";
import { z } from "zod";
import { BACKUP_IGNORE_LINE_MAX_LENGTH, BACKUP_IGNORE_MAX_LINES } from "./daemon/backups";
import { POWER_ACTIONS } from "./daemon/servers";

/**
 * Zeitpläne: Cron-Ausdruck (5 Felder) und eine Folge von Aufgaben (Befehl, Power-Aktion, Backup). Der Worker
 * führt fällige Zeitpläne aus; Panel und Worker berechnen die nächste Ausführung gleich.
 */

/** Zeitzone, in der Cron-Ausdrücke gelten (wie die Anzeige im Panel) */
export const SCHEDULE_TIME_ZONE = "Europe/Berlin";

export const SCHEDULES_PER_SERVER = 25;
export const TASKS_PER_SCHEDULE = 10;
/** Höchste Wartezeit vor einer Aufgabe in Sekunden */
export const TASK_MAX_OFFSET_SECONDS = 900;
export const TASK_COMMAND_MAX_LENGTH = 4000;

export const TASK_ACTIONS = ["command", "power", "backup"] as const;
export type TaskAction = (typeof TASK_ACTIONS)[number];

export const SCHEDULE_RUN_STATUSES = ["ok", "failed", "skipped"] as const;
export type ScheduleRunStatus = (typeof SCHEDULE_RUN_STATUSES)[number];

/** Erlaubte Zeichen eines Cron-Felds: Ziffern, Namen (JAN, MON), * , - / sowie L und # */
const cronFieldSchema = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .regex(/^[0-9A-Za-z*,/#-]+$/, { error: "validation.cronField" })
  .refine((value) => !/[Hh]/.test(value), { error: "validation.cronField" });

export const scheduleCronSchema = z
  .object({
    minute: cronFieldSchema,
    hour: cronFieldSchema,
    dayOfMonth: cronFieldSchema,
    month: cronFieldSchema,
    dayOfWeek: cronFieldSchema,
  })
  .superRefine((cron, context) => {
    if (nextScheduleRun(cron, new Date()) === null) {
      context.addIssue({ code: "custom", path: ["minute"], message: "validation.cron" });
    }
  });
export type ScheduleCron = z.infer<typeof scheduleCronSchema>;

export function cronExpression(cron: ScheduleCron): string {
  return [cron.minute, cron.hour, cron.dayOfMonth, cron.month, cron.dayOfWeek].join(" ");
}

/**
 * Nächste Ausführung nach `after` (ausschließlich) in SCHEDULE_TIME_ZONE; null bei ungültigem Ausdruck
 * oder wenn es keinen Termin mehr gibt (z. B. 31. Februar).
 */
export function nextScheduleRun(cron: ScheduleCron, after: Date): Date | null {
  try {
    const expression = CronExpressionParser.parse(cronExpression(cron), {
      currentDate: after,
      tz: SCHEDULE_TIME_ZONE,
      strict: false,
    });
    return expression.next().toDate();
  } catch {
    return null;
  }
}

/** Die nächsten `count` Termine, für die Vorschau im Formular */
export function upcomingScheduleRuns(cron: ScheduleCron, after: Date, count: number): Date[] {
  const runs: Date[] = [];
  let cursor = after;
  for (let i = 0; i < count; i++) {
    const next = nextScheduleRun(cron, cursor);
    if (!next) {
      break;
    }
    runs.push(next);
    cursor = next;
  }
  return runs;
}

/** Vorlagen für häufige Zeitpläne */
export const SCHEDULE_PRESETS = {
  hourly: { minute: "0", hour: "*", dayOfMonth: "*", month: "*", dayOfWeek: "*" },
  daily: { minute: "0", hour: "4", dayOfMonth: "*", month: "*", dayOfWeek: "*" },
  weekly: { minute: "0", hour: "4", dayOfMonth: "*", month: "*", dayOfWeek: "1" },
  every15: { minute: "*/15", hour: "*", dayOfMonth: "*", month: "*", dayOfWeek: "*" },
} as const satisfies Record<string, ScheduleCron>;

export const backupTaskPayloadSchema = z.object({
  /** Ausnahmen wie in .gitignore */
  ignore: z.array(z.string().min(1).max(BACKUP_IGNORE_LINE_MAX_LENGTH)).max(BACKUP_IGNORE_MAX_LINES),
  /** null: Standardziel */
  targetId: z.string().min(1).max(32).nullable(),
});
export type BackupTaskPayload = z.infer<typeof backupTaskPayloadSchema>;

/** Aufgabe mit geprüftem Inhalt; payload ist in der Datenbank ein Text (Befehl, Aktion oder JSON). */
export const taskInputSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("command"),
    command: z
      .string()
      .trim()
      .min(1)
      .max(TASK_COMMAND_MAX_LENGTH)
      .refine((value) => !/[\r\n]/.test(value), { error: "validation.singleLine" }),
  }),
  z.object({ action: z.literal("power"), power: z.enum(POWER_ACTIONS) }),
  z.object({ action: z.literal("backup"), backup: backupTaskPayloadSchema }),
]);
export type TaskInput = z.infer<typeof taskInputSchema>;

export function encodeTaskPayload(task: TaskInput): string {
  switch (task.action) {
    case "command":
      return task.command;
    case "power":
      return task.power;
    case "backup":
      return JSON.stringify(task.backup);
  }
}

/** Liest eine gespeicherte Aufgabe; null bei unlesbarem Inhalt. */
export function decodeTask(action: TaskAction, payload: string): TaskInput | null {
  let candidate: unknown;
  switch (action) {
    case "command":
      candidate = { action, command: payload };
      break;
    case "power":
      candidate = { action, power: payload };
      break;
    case "backup":
      try {
        candidate = { action, backup: JSON.parse(payload) as unknown };
      } catch {
        return null;
      }
      break;
  }
  const parsed = taskInputSchema.safeParse(candidate);
  return parsed.success ? parsed.data : null;
}

/** Wartezeit vor einer Aufgabe (Sekunden) */
export const taskOffsetSchema = z.coerce.number().int().min(0).max(TASK_MAX_OFFSET_SECONDS);
