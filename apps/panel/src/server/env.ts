import "server-only";
import { z } from "zod";
import { envSchemas, parseEnv } from "@gsp/shared/server";

const panelEnvSchema = z.object({
  NODE_ENV: envSchemas.nodeEnv,
  DATABASE_URL: envSchemas.databaseUrl,
  REDIS_URL: envSchemas.redisUrl,
  APP_URL: z.url().transform((value) => value.replace(/\/+$/, "")),
  APP_KEY: envSchemas.appKey,
  AUTH_SECRET: z.string().min(32, "AUTH_SECRET muss mindestens 32 Zeichen lang sein."),
  LOG_LEVEL: envSchemas.logLevel,
});

export type PanelEnv = z.infer<typeof panelEnvSchema>;

let cached: PanelEnv | undefined;

/**
 * Umgebungsvariablen werden beim ersten Zugriff geprüft, nicht beim Import.
 * So kann `next build` ohne Produktionsgeheimnisse laufen; zur Laufzeit bricht ein Fehler sofort mit Klartext ab.
 */
export function env(): PanelEnv {
  cached ??= parseEnv(panelEnvSchema);
  return cached;
}
