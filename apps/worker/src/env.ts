import { z } from "zod";
import { envSchemas, parseEnv } from "@gsp/shared/server";

const workerEnvSchema = z.object({
  NODE_ENV: envSchemas.nodeEnv,
  DATABASE_URL: envSchemas.databaseUrl,
  REDIS_URL: envSchemas.redisUrl,
  APP_KEY: envSchemas.appKey,
  /** Adresse des Panels für Links in Benachrichtigungen; ohne sie fehlen die Links */
  APP_URL: z.url().optional(),
  LOG_LEVEL: envSchemas.logLevel,
  /** Anzahl parallel laufender Jobs pro Queue */
  WORKER_CONCURRENCY: z.coerce.number().int().min(1).max(64).default(4),
  /** Ordner von deploy/update.sh (Daemon-Binaries für die Nodes); fehlt er, passiert nichts */
  UPDATE_DIR: z.string().min(1).default("/update"),
});

export type WorkerEnv = z.infer<typeof workerEnvSchema>;

export function loadEnv(): WorkerEnv {
  return parseEnv(workerEnvSchema);
}
