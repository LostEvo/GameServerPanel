import { z } from "zod";
import { fqdnSchema } from "./nodes";

/**
 * Datenbanken pro Server: Das Panel legt auf einem MariaDB/MySQL-Host eine Datenbank und einen
 * Benutzer an, der nur auf diese Datenbank zugreifen darf. Namen bildet das Panel selbst (Präfix aus der
 * Kurz-ID des Servers), damit sich Server auf einem Host nie in die Quere kommen.
 */

/** Höchstlänge in MariaDB: Datenbanknamen 64, Benutzernamen 80 (MySQL 32) */
const DATABASE_NAME_MAX = 64;
export const DATABASE_USER_MAX = 32;
/** Eingabe des Nutzers; Präfix "s<kurz-id>_" (10 Zeichen) kommt dazu */
export const DATABASE_SUFFIX_MAX = 48;
export const DATABASE_PASSWORD_LENGTH = 32;
/** Höchstzahl gleichzeitiger Verbindungen pro Benutzer (0 = keine Grenze) */
export const DATABASE_MAX_CONNECTIONS = 1000;

/** Rechte des Benutzers auf seiner Datenbank; GRANT OPTION und Rechte auf andere Datenbanken nie */
export const DATABASE_GRANTS = [
  "SELECT",
  "INSERT",
  "UPDATE",
  "DELETE",
  "CREATE",
  "DROP",
  "ALTER",
  "INDEX",
  "REFERENCES",
  "CREATE TEMPORARY TABLES",
  "LOCK TABLES",
  "EXECUTE",
  "CREATE VIEW",
  "SHOW VIEW",
  "CREATE ROUTINE",
  "ALTER ROUTINE",
  "EVENT",
  "TRIGGER",
] as const;

/** Teil des Datenbanknamens, den der Nutzer wählt */
export const databaseSuffixSchema = z
  .string()
  .trim()
  .min(1)
  .max(DATABASE_SUFFIX_MAX)
  .regex(/^[A-Za-z0-9_]+$/, { error: "validation.databaseName" });

/**
 * Von wo sich der Benutzer verbinden darf: "%" (überall), eine Adresse, ein Muster mit % oder _ oder
 * ein Netz in der Schreibweise von MariaDB (192.168.1.0/255.255.255.0).
 */
export const databaseRemoteSchema = z
  .string()
  .trim()
  .min(1)
  .max(191)
  .regex(/^[0-9A-Za-z.%_:/-]+$/, { error: "validation.databaseRemote" });

export const databaseCreateSchema = z.object({
  name: databaseSuffixSchema,
  remote: databaseRemoteSchema.default("%"),
});
export type DatabaseCreateInput = z.infer<typeof databaseCreateSchema>;

const hostUserSchema = z
  .string()
  .trim()
  .min(1)
  .max(80)
  .regex(/^[^\s'"`\\]+$/, { error: "validation.databaseUser" });

export const databaseHostSchema = z.object({
  name: z.string().trim().min(1).max(64),
  host: fqdnSchema.refine((value) => value.length > 0, { error: "validation.required" }),
  port: z.coerce.number().int().min(1).max(65_535),
  username: hostUserSchema,
  /** Leer beim Bearbeiten: altes Passwort behalten */
  password: z.string().max(255),
  /** null: keine Grenze */
  maxDatabases: z.coerce.number().int().min(0).max(100_000).nullable(),
  /** null: für Server auf allen Nodes */
  nodeId: z.string().min(1).max(32).nullable(),
});
export type DatabaseHostInput = z.infer<typeof databaseHostSchema>;

/** Präfix der Namen eines Servers: "s" und die Kurz-ID (8 Hex-Zeichen) */
export function databasePrefix(shortId: string): string {
  return `s${shortId}_`;
}

export function databaseName(shortId: string, suffix: string): string {
  return `${databasePrefix(shortId)}${suffix}`.slice(0, DATABASE_NAME_MAX);
}

/** Bezeichner in Backticks; nur für geprüfte Namen ([A-Za-z0-9_]) */
export function quoteIdentifier(name: string): string {
  if (!/^[A-Za-z0-9_]{1,64}$/.test(name)) {
    throw new Error(`Ungültiger Bezeichner: ${name}`);
  }
  return `\`${name}\``;
}

/** Verbindungsangaben für Clients, z. B. für Konfigurationsdateien von Plugins */
export function databaseConnectionString(input: {
  host: string;
  port: number;
  username: string;
  password: string;
  database: string;
}): string {
  const host = input.host.includes(":") ? `[${input.host}]` : input.host;
  return `mysql://${encodeURIComponent(input.username)}:${encodeURIComponent(input.password)}@${host}:${input.port}/${input.database}`;
}
