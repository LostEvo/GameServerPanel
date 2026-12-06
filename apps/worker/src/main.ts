import { Queue, Worker, type Job } from "bullmq";
import { Redis } from "ioredis";
import { createDatabaseClient } from "@gsp/db";
import { loadEnv } from "./env";
import { runCleanup } from "./jobs/cleanup";
import { createLogger } from "./logger";
import { MAINTENANCE_JOBS, QUEUE_NAMES } from "./queues";

const CLEANUP_INTERVAL_MS = 15 * 60 * 1000;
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

  const maintenanceWorker = new Worker(
    QUEUE_NAMES.maintenance,
    async (job: Job) => {
      switch (job.name) {
        case MAINTENANCE_JOBS.cleanup: {
          const result = await runCleanup(db);
          logger.info({ job: job.id, ...result }, "Aufräumen abgeschlossen");
          return result;
        }
        default:
          throw new Error(`Unbekannter Job "${job.name}" in Queue ${QUEUE_NAMES.maintenance}`);
      }
    },
    { connection, concurrency: 1 },
  );

  maintenanceWorker.on("failed", (job, error) => {
    logger.error({ job: job?.id, name: job?.name, err: error }, "Job fehlgeschlagen");
  });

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
      await maintenanceWorker.close();
      await maintenanceQueue.close();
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
