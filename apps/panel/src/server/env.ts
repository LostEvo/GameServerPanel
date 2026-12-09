import "server-only";
import { z } from "zod";
import { envSchemas, parseEnv } from "@gsp/shared/server";

/** Leere Werte (z. B. `DISCORD_CLIENT_ID=` aus .env.example) gelten als nicht gesetzt. */
const optionalSecret = z
  .string()
  .trim()
  .optional()
  .transform((value) => (value ? value : undefined));

const panelEnvSchema = z.object({
  NODE_ENV: envSchemas.nodeEnv,
  DATABASE_URL: envSchemas.databaseUrl,
  REDIS_URL: envSchemas.redisUrl,
  APP_URL: z.url().transform((value) => value.replace(/\/+$/, "")),
  APP_KEY: envSchemas.appKey,
  AUTH_SECRET: z.string().min(32, "AUTH_SECRET muss mindestens 32 Zeichen lang sein."),
  LOG_LEVEL: envSchemas.logLevel,
  /** Discord-Login ist nur verfügbar, wenn beide Werte gesetzt sind. */
  DISCORD_CLIENT_ID: optionalSecret,
  DISCORD_CLIENT_SECRET: optionalSecret,
  /**
   * Einrichtungscode aus deploy/install.sh: Solange es keinen Root-Admin gibt, legt nur an, wer ihn kennt,
   * unter /setup das erste Konto an. Ohne den Wert genügt wie bisher die erste Registrierung.
   */
  SETUP_TOKEN: optionalSecret,
  /** Domain einer Node auf demselben Host (deploy/install.sh); füllt den Assistenten vor */
  SETUP_NODE_FQDN: optionalSecret,
  /** Ordner von deploy/update.sh (Admin → Updates); fehlt er, ist der Update-Dienst nicht eingerichtet */
  UPDATE_DIR: z.string().min(1).default("/update"),
  /** Hinter Caddy/Reverse Proxy: Client-IP aus X-Forwarded-For übernehmen. */
  TRUST_PROXY: z
    .enum(["true", "false"])
    .default("true")
    .transform((value) => value === "true"),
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

export function isDiscordConfigured(): boolean {
  const config = env();
  return Boolean(config.DISCORD_CLIENT_ID && config.DISCORD_CLIENT_SECRET);
}

/** Cookies nur mit Secure-Flag, wenn das Panel über HTTPS erreichbar ist. */
export function secureCookies(): boolean {
  return env().APP_URL.startsWith("https://");
}
