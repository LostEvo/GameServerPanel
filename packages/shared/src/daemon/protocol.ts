import { z } from "zod";

/**
 * Vertrag zwischen Panel und Daemon (Go, daemon/). Der Daemon liefert diese Formen;
 * Panel und Worker prüfen jede Antwort mit den Schemas, bevor sie etwas speichern.
 * Alle Größen in Byte, Zeitpunkte als ISO-8601 in UTC.
 *
 * Beispielantworten des echten Daemons liegen in daemon/testdata/contract; contract.test.ts prüft sie
 * gegen diese Schemas, damit beide Seiten nicht auseinanderlaufen.
 */
export const DAEMON_API_VERSION = 1;

const bytes = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);

/** GET /api/system */
export const daemonSystemSchema = z.object({
  version: z.string().min(1).max(32),
  apiVersion: z.number().int().positive(),
  os: z.string().max(128),
  kernel: z.string().max(128),
  architecture: z.string().max(32),
  cpuModel: z.string().max(191),
  cpuThreads: z.number().int().positive(),
  memoryTotal: bytes,
  diskTotal: bytes,
  uptimeSeconds: z.number().nonnegative(),
  docker: z.object({
    version: z.string().max(64),
    running: z.boolean(),
    containersRunning: z.number().int().nonnegative(),
    containersTotal: z.number().int().nonnegative(),
  }),
});
export type DaemonSystemInfo = z.infer<typeof daemonSystemSchema>;

/**
 * Ein Minutenwert. cpu ist die mittlere Auslastung aller Kerne in Prozent (0–100),
 * netRx/netTx sind die in dieser Minute übertragenen Byte (Differenz, kein Zählerstand).
 */
export const daemonMetricSampleSchema = z.object({
  ts: z.iso.datetime(),
  cpu: z.number().min(0).max(100),
  memUsed: bytes,
  memTotal: bytes,
  diskUsed: bytes,
  diskTotal: bytes,
  netRx: bytes,
  netTx: bytes,
});
export type DaemonMetricSample = z.infer<typeof daemonMetricSampleSchema>;

/** Der Daemon puffert Minutenwerte für 24 h. */
export const DAEMON_METRIC_INTERVAL_SECONDS = 60;
export const DAEMON_METRIC_BUFFER_HOURS = 24;

/** GET /api/metrics?since=<ISO> – nur Werte mit ts > since, aufsteigend sortiert. */
export const daemonMetricsSchema = z.object({
  intervalSeconds: z.literal(DAEMON_METRIC_INTERVAL_SECONDS),
  samples: z
    .array(daemonMetricSampleSchema)
    .max((DAEMON_METRIC_BUFFER_HOURS * 3600) / DAEMON_METRIC_INTERVAL_SECONDS),
});
export type DaemonMetrics = z.infer<typeof daemonMetricsSchema>;
