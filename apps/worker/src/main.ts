import { Queue, Worker, type Job } from "bullmq";
import { Redis } from "ioredis";
import { createDatabaseClient } from "@gsp/db";
import { loadEnv } from "./env";
import { runCleanup } from "./jobs/cleanup";
import { runDaemonUpdates } from "./jobs/daemon-updates";
import { compactNodeMetrics, compactServerMetrics } from "./jobs/metrics-compaction";
import { pollNodeTelemetry } from "./jobs/node-telemetry";
import { deliverNotifications, updateNodeAvailability } from "./jobs/notifications";
import { claimDueSchedules, runSchedule } from "./jobs/schedules";
import { createLogger } from "./logger";
import {
  MAINTENANCE_JOBS,
  NOTIFICATION_JOBS,
  QUEUE_NAMES,
  SCHEDULE_JOBS,
  TELEMETRY_JOBS,
  type ScheduleRunJobData,
} from "./queues";

const CLEANUP_INTERVAL_MS = 15 * 60 * 1000;
const COMPACTION_INTERVAL_MS = 60 * 60 * 1000;
const TELEMETRY_INTERVAL_MS = 60 * 1000;
const SCHEDULE_TICK_MS = 15 * 1000;
const NOTIFICATION_TICK_MS = 5 * 1000;
/** Ausführungen warten meist nur; mehr parallele Läufe als sonstige Jobs kosten kaum etwas */
const SCHEDULE_RUN_CONCURRENCY_FACTOR = 4;
const SHUTDOWN_TIMEOUT_MS = 30_000;

async function main(): Promise<void> {
  const env = loadEnv();
  const logger = createLogger(env.LOG_LEVEL, env.NODE_ENV === "development");
  const db = createDatabaseClient({ url: env.DATABASE_URL, connectionLimit: env.WORKER_CONCURRENCY + 1 });

  // BullMQ-Worker blockieren auf Redis; dafür darf ioredis Befehle nicht nach N Versuchen abbrechen.
  const connection = new Redis(env.REDIS_URL, { maxRetriesPerRequest: null, connectionName: "gsp-worker" });
  connection.on("error", (error) => {
    logger.error({ err: error }, "Redis-Verbindungsfehler");
  });

  const maintenanceQueue = new Queue(QUEUE_NAMES.maintenance, { connection });
  await maintenanceQueue.upsertJobScheduler(
    "cleanup-every-15m",
    { every: CLEANUP_INTERVAL_MS },
    { name: MAINTENANCE_JOBS.cleanup, opts: { removeOnComplete: 50, removeOnFail: 200 } },
  );

  await maintenanceQueue.upsertJobScheduler(
    "compact-metrics-hourly",
    { every: COMPACTION_INTERVAL_MS },
    { name: MAINTENANCE_JOBS.compactMetrics, opts: { removeOnComplete: 50, removeOnFail: 200 } },
  );

  // Eigene Queue, damit langsame oder hängende Daemons das Aufräumen nicht aufhalten.
  const telemetryQueue = new Queue(QUEUE_NAMES.telemetry, { connection });
  await telemetryQueue.upsertJobScheduler(
    "poll-nodes-every-minute",
    { every: TELEMETRY_INTERVAL_MS },
    { name: TELEMETRY_JOBS.pollNodes, opts: { removeOnComplete: 20, removeOnFail: 100 } },
  );

  const scheduleTickQueue = new Queue(QUEUE_NAMES.scheduleTick, { connection });
  await scheduleTickQueue.upsertJobScheduler(
    "schedule-tick",
    { every: SCHEDULE_TICK_MS },
    { name: SCHEDULE_JOBS.tick, opts: { removeOnComplete: 20, removeOnFail: 100 } },
  );
  // Eigene Queue: langsame Antworten von Discord halten Telemetrie und Zeitpläne nicht auf.
  const notificationQueue = new Queue(QUEUE_NAMES.notifications, { connection });
  await notificationQueue.upsertJobScheduler(
    "deliver-notifications",
    { every: NOTIFICATION_TICK_MS },
    { name: NOTIFICATION_JOBS.deliver, opts: { removeOnComplete: 20, removeOnFail: 100 } },
  );
  const scheduleRunQueue = new Queue<ScheduleRunJobData>(QUEUE_NAMES.scheduleRuns, { connection });
  // Wird der Worker beendet, brechen laufende Zeitpläne ihre Wartezeit ab und geben sich frei.
  const scheduleAbort = new AbortController();

  const maintenanceWorker = new Worker(
    QUEUE_NAMES.maintenance,
    async (job: Job) => {
      switch (job.name) {
        case MAINTENANCE_JOBS.cleanup: {
          const result = await runCleanup(db);
          logger.info({ job: job.id, ...result }, "Aufräumen abgeschlossen");
          return result;
        }
        case MAINTENANCE_JOBS.compactMetrics: {
          const nodes = await compactNodeMetrics(db);
          const servers = await compactServerMetrics(db);
          logger.info({ job: job.id, nodes, servers }, "Messwerte verdichtet");
          return { nodes, servers };
        }
        default:
          throw new Error(`Unbekannter Job "${job.name}" in Queue ${QUEUE_NAMES.maintenance}`);
      }
    },
    { connection, concurrency: 1 },
  );

  const telemetryWorker = new Worker(
    QUEUE_NAMES.telemetry,
    async (job: Job) => {
      if (job.name !== TELEMETRY_JOBS.pollNodes) {
        throw new Error(`Unbekannter Job "${job.name}" in Queue ${QUEUE_NAMES.telemetry}`);
      }
      const result = await pollNodeTelemetry(db, env.APP_KEY);
      const availability = await updateNodeAvailability(db, result.results);
      if (availability.offline > 0 || availability.online > 0) {
        logger.info(availability, "Erreichbarkeit von Nodes geändert");
      }
      try {
        const updates = await runDaemonUpdates(db, env.APP_KEY, env.UPDATE_DIR);
        if (updates.started > 0 || updates.failed > 0 || updates.completed > 0 || updates.errors?.length) {
          logger.info(updates, "Daemon-Updates");
        }
      } catch (error) {
        logger.error({ err: error }, "Daemon-Updates nicht geprüft");
      }
      for (const entry of result.results) {
        if (!entry.ok) {
          logger.warn({ nodeId: entry.nodeId, error: entry.error }, "Node nicht erreichbar");
        } else if (entry.serverMetricsError) {
          logger.warn(
            { nodeId: entry.nodeId, error: entry.serverMetricsError },
            "Messwerte der Server nicht abrufbar",
          );
        }
      }
      logger.debug(
        {
          nodes: result.nodes,
          reachable: result.reachable,
          samples: result.samples,
          serverSamples: result.serverSamples,
        },
        "Telemetrie abgefragt",
      );
      return {
        nodes: result.nodes,
        reachable: result.reachable,
        samples: result.samples,
        serverSamples: result.serverSamples,
      };
    },
    { connection, concurrency: 1 },
  );

  const scheduleTickWorker = new Worker(
    QUEUE_NAMES.scheduleTick,
    async (job: Job) => {
      if (job.name !== SCHEDULE_JOBS.tick) {
        throw new Error(`Unbekannter Job "${job.name}" in Queue ${QUEUE_NAMES.scheduleTick}`);
      }
      const claimed = await claimDueSchedules(db);
      for (const entry of claimed) {
        await scheduleRunQueue.add(SCHEDULE_JOBS.run, entry, {
          jobId: `schedule-${entry.scheduleId}-${Date.now()}`,
          removeOnComplete: 200,
          removeOnFail: 500,
        });
      }
      if (claimed.length > 0) {
        logger.debug({ claimed: claimed.length }, "Fällige Zeitpläne übergeben");
      }
      return { claimed: claimed.length };
    },
    { connection, concurrency: 1 },
  );

  const scheduleRunWorker = new Worker<ScheduleRunJobData>(
    QUEUE_NAMES.scheduleRuns,
    async (job) => {
      const result = await runSchedule(db, env.APP_KEY, job.data.scheduleId, {
        signal: scheduleAbort.signal,
      });
      const log = {
        job: job.id,
        scheduleId: result.scheduleId,
        manual: job.data.manual,
        error: result.error,
      };
      if (result.status === "failed") {
        logger.warn(log, "Zeitplan fehlgeschlagen");
      } else {
        logger.info({ ...log, status: result.status }, "Zeitplan ausgeführt");
      }
      return { status: result.status, tasks: result.tasks.length };
    },
    {
      connection,
      concurrency: env.WORKER_CONCURRENCY * SCHEDULE_RUN_CONCURRENCY_FACTOR,
      // Ein abgebrochener Lauf wird nicht wiederholt: Befehle sollen nicht doppelt ankommen.
      maxStalledCount: 0,
    },
  );

  const notificationWorker = new Worker(
    QUEUE_NAMES.notifications,
    async (job: Job) => {
      if (job.name !== NOTIFICATION_JOBS.deliver) {
        throw new Error(`Unbekannter Job "${job.name}" in Queue ${QUEUE_NAMES.notifications}`);
      }
      const result = await deliverNotifications(db, env.APP_KEY, { appUrl: env.APP_URL ?? "" });
      if (result.failed > 0 || result.retried > 0) {
        logger.warn(result, "Benachrichtigungen nicht vollständig zugestellt");
      } else if (result.sent > 0) {
        logger.debug(result, "Benachrichtigungen zugestellt");
      }
      return result;
    },
    { connection, concurrency: 1 },
  );

  const workers = [
    maintenanceWorker,
    telemetryWorker,
    scheduleTickWorker,
    scheduleRunWorker,
    notificationWorker,
  ];
  for (const worker of workers) {
    worker.on("failed", (job, error) => {
      logger.error({ job: job?.id, name: job?.name, err: error }, "Job fehlgeschlagen");
    });
  }

  logger.info({ queues: Object.values(QUEUE_NAMES) }, "Worker gestartet");

  let shuttingDown = false;
  async function shutdown(signal: string): Promise<void> {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    logger.info({ signal }, "Worker wird beendet");
    const timer = setTimeout(() => {
      logger.error("Beenden dauert zu lange, erzwinge Abbruch");
      process.exit(1);
    }, SHUTDOWN_TIMEOUT_MS);
    try {
      await scheduleTickWorker.close();
      scheduleAbort.abort();
      await Promise.all(workers.map((worker) => worker.close()));
      await Promise.all(
        [maintenanceQueue, telemetryQueue, scheduleTickQueue, scheduleRunQueue, notificationQueue].map(
          (queue) => queue.close(),
        ),
      );
      await connection.quit();
      await db.$disconnect();
    } finally {
      clearTimeout(timer);
    }
  }

  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.once(signal, () => {
      void shutdown(signal).then(() => process.exit(0));
    });
  }
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
