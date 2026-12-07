import { z } from "zod";
import { parseAppKey } from "./crypto";

/** Bausteine für die Prüfung von Umgebungsvariablen; jede App setzt daraus ihr eigenes Schema zusammen. */
export const envSchemas = {
  nodeEnv: z.enum(["development", "test", "production"]).default("development"),
  databaseUrl: z.url().refine((value) => value.startsWith("mysql://") || value.startsWith("mariadb://"), {
    error: "DATABASE_URL muss mit mysql:// oder mariadb:// beginnen.",
  }),
  redisUrl: z.url().refine((value) => value.startsWith("redis://") || value.startsWith("rediss://"), {
    error: "REDIS_URL muss mit redis:// oder rediss:// beginnen.",
  }),
  appKey: z.string().transform((value, context) => {
    try {
      return parseAppKey(value);
    } catch (error) {
      context.addIssue({ code: "custom", message: (error as Error).message });
      return z.NEVER;
    }
  }),
  logLevel: z.enum(["fatal", "error", "warn", "info", "debug", "trace"]).default("info"),
};

/** Prüft ein Schema gegen process.env und bricht mit einer lesbaren Liste aller Fehler ab. */
export function parseEnv<T extends z.ZodType>(
  schema: T,
  source: NodeJS.ProcessEnv = process.env,
): z.infer<T> {
  const result = schema.safeParse(source);
  if (!result.success) {
    const lines = result.error.issues.map(
      (issue) => `  - ${issue.path.join(".") || "(env)"}: ${issue.message}`,
    );
    throw new Error(`Ungültige Umgebungsvariablen:\n${lines.join("\n")}`);
  }
  return result.data;
}
