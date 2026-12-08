/** Namen aller Queues; Panel und Worker verwenden dieselben Konstanten. */
export const QUEUE_NAMES = {
  maintenance: "maintenance",
  telemetry: "telemetry",
  /** Takt, der fällige Zeitpläne beansprucht */
  scheduleTick: "schedule-tick",
  /** Einzelne Ausführungen von Zeitplänen; sie warten oft lange zwischen Aufgaben */
  scheduleRuns: "schedule-runs",
  /** Zustellung von Discord-Benachrichtigungen aus dem Ausgang */
  notifications: "notifications",
} as const;

export const MAINTENANCE_JOBS = {
  cleanup: "cleanup",
  compactMetrics: "compact-metrics",
} as const;

export const TELEMETRY_JOBS = {
  pollNodes: "poll-nodes",
} as const;

export const NOTIFICATION_JOBS = {
  deliver: "deliver",
} as const;

export const SCHEDULE_JOBS = {
  tick: "tick",
  run: "run-schedule",
} as const;

export interface ScheduleRunJobData {
  scheduleId: string;
  manual: boolean;
}

export type MaintenanceJobName = (typeof MAINTENANCE_JOBS)[keyof typeof MAINTENANCE_JOBS];
