/** Namen aller Queues; Panel und Worker verwenden dieselben Konstanten. */
export const QUEUE_NAMES = {
  maintenance: "maintenance",
} as const;

export const MAINTENANCE_JOBS = {
  cleanup: "cleanup",
} as const;

export type MaintenanceJobName = (typeof MAINTENANCE_JOBS)[keyof typeof MAINTENANCE_JOBS];
