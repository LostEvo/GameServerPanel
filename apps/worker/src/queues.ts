/** Namen aller Queues; Panel und Worker verwenden dieselben Konstanten. */
export const QUEUE_NAMES = {
  maintenance: "maintenance",
  telemetry: "telemetry",
} as const;

export const MAINTENANCE_JOBS = {
  cleanup: "cleanup",
  compactMetrics: "compact-metrics",
} as const;

export const TELEMETRY_JOBS = {
  pollNodes: "poll-nodes",
} as const;

export type MaintenanceJobName = (typeof MAINTENANCE_JOBS)[keyof typeof MAINTENANCE_JOBS];
