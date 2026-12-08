import { z } from "zod";
import { BACKUP_TARGET_TYPES, type BackupTargetType, type DaemonBackupTarget } from "../daemon/backups";
import { fqdnSchema } from "../nodes";

/**
 * Backup-Ziele: Zugangsdaten je Typ (im Panel verschlüsselt gespeichert) und ihre Übersetzung in
 * rclone-Optionen für den Daemon.
 */

/** Anbieter für S3-kompatible Ziele (rclone-Option provider); Hetzner, Backblaze B2 u. a. laufen als "Other" */
export const S3_PROVIDERS = ["AWS", "Cloudflare", "Minio", "Wasabi", "Other"] as const;
export type S3Provider = (typeof S3_PROVIDERS)[number];

/** Zieltypen mit Anmeldung über OAuth im Browser */
export const OAUTH_BACKUP_TARGET_TYPES = ["onedrive", "gdrive", "dropbox"] as const;
export type OAuthBackupTargetType = (typeof OAUTH_BACKUP_TARGET_TYPES)[number];

export function isOAuthTargetType(type: BackupTargetType): type is OAuthBackupTargetType {
  return (OAUTH_BACKUP_TARGET_TYPES as readonly string[]).includes(type);
}

/** Felder mit Geheimnissen; beim Bearbeiten bedeutet ein leeres Feld „unverändert lassen“. */
export const BACKUP_TARGET_SECRET_FIELDS = [
  "secretAccessKey",
  "password",
  "privateKey",
  "clientSecret",
] as const;

/** Ordner beim Ziel: ohne führende und abschließende Schrägstriche, ohne "." und ".." */
export const backupFolderSchema = z
  .string()
  .trim()
  .max(512)
  .transform((value) =>
    value
      .replace(/\\/g, "/")
      .replace(/^\/+|\/+$/g, "")
      .replace(/\/{2,}/g, "/"),
  )
  .refine(
    (value) =>
      // eslint-disable-next-line no-control-regex
      !/[\u0000-\u001f]/.test(value) && value.split("/").every((part) => part !== "." && part !== ".."),
    { error: "validation.backupFolder" },
  );

/** S3-Bucket nach den Regeln von AWS (gilt so auch bei den anderen Anbietern) */
export const s3BucketSchema = z
  .string()
  .trim()
  .regex(/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/, { error: "validation.s3Bucket" });

const optionalUrl = z
  .string()
  .trim()
  .max(255)
  .refine((value) => value === "" || /^https?:\/\/[^\s/]+(\/\S*)?$/.test(value), { error: "validation.url" });

/** Token, wie rclone es speichert (JSON von golang.org/x/oauth2) */
export const rcloneTokenSchema = z.object({
  access_token: z.string().min(1).max(8192),
  token_type: z.string().max(32).optional(),
  refresh_token: z.string().max(8192).optional(),
  expiry: z.string().max(64).optional(),
});
export type RcloneToken = z.infer<typeof rcloneTokenSchema>;

/** Prüft ein Token als JSON-Text, wie es in der Konfiguration steht. */
export function parseRcloneToken(value: string): RcloneToken | null {
  try {
    const parsed = rcloneTokenSchema.safeParse(JSON.parse(value));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

const localConfigSchema = z.object({ type: z.literal("local") });

const s3ConfigSchema = z
  .object({
    type: z.literal("s3"),
    provider: z.enum(S3_PROVIDERS),
    endpoint: optionalUrl,
    region: z
      .string()
      .trim()
      .max(64)
      .regex(/^[a-z0-9-]*$/, { error: "validation.format" }),
    bucket: s3BucketSchema,
    folder: backupFolderSchema,
    accessKeyId: z.string().trim().min(1).max(256),
    secretAccessKey: z.string().min(1).max(512),
  })
  .refine((value) => value.provider === "AWS" || value.endpoint !== "", {
    path: ["endpoint"],
    error: "validation.s3Endpoint",
  });

const sftpConfigSchema = z
  .object({
    type: z.literal("sftp"),
    host: fqdnSchema.refine((value) => value.length > 0, { error: "validation.required" }),
    port: z.coerce.number().int().min(1).max(65_535),
    user: z.string().trim().min(1).max(128),
    password: z.string().max(256),
    /** Privater Schlüssel im PEM- oder OpenSSH-Format */
    privateKey: z.string().max(16_384),
    folder: backupFolderSchema,
  })
  .refine((value) => value.password !== "" || value.privateKey.trim() !== "", {
    path: ["password"],
    error: "validation.sftpCredentials",
  })
  .refine((value) => value.privateKey.trim() === "" || value.privateKey.includes("PRIVATE KEY"), {
    path: ["privateKey"],
    error: "validation.privateKey",
  });

const oauthFields = {
  clientId: z.string().trim().min(1).max(512),
  clientSecret: z.string().max(512),
  /** rclone-Token als JSON; leer, solange das Konto nicht verbunden ist */
  token: z.string().max(16_384),
  /** Angezeigtes Konto (E-Mail oder Name), nur zur Information */
  account: z.string().max(255),
  folder: backupFolderSchema,
};

const onedriveConfigSchema = z.object({
  type: z.literal("onedrive"),
  ...oauthFields,
  driveId: z.string().max(255),
  driveType: z.enum(["personal", "business", "documentLibrary", ""]),
});
const gdriveConfigSchema = z.object({ type: z.literal("gdrive"), ...oauthFields });
const dropboxConfigSchema = z.object({ type: z.literal("dropbox"), ...oauthFields });

export const backupTargetConfigSchema = z.discriminatedUnion("type", [
  localConfigSchema,
  s3ConfigSchema,
  sftpConfigSchema,
  onedriveConfigSchema,
  gdriveConfigSchema,
  dropboxConfigSchema,
]);
export type BackupTargetConfig = z.infer<typeof backupTargetConfigSchema>;
export type OAuthBackupTargetConfig = Extract<BackupTargetConfig, { type: OAuthBackupTargetType }>;

/** Prüft die gespeicherte Konfiguration; null bei unlesbaren oder veralteten Daten. */
export function parseBackupTargetConfig(value: unknown): BackupTargetConfig | null {
  const parsed = backupTargetConfigSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

/**
 * Übernimmt beim Bearbeiten leer gelassene Geheimnisse aus der alten Konfiguration. Bei OAuth-Zielen
 * bleiben Token und Konto erhalten, solange dieselbe App (Client-ID) genutzt wird.
 */
export function mergeBackupTargetSecrets(
  next: Record<string, unknown>,
  previous: BackupTargetConfig | null,
): Record<string, unknown> {
  if (!previous || previous.type !== next.type) {
    return next;
  }
  const merged: Record<string, unknown> = { ...next };
  const old = previous as Record<string, unknown>;
  for (const field of BACKUP_TARGET_SECRET_FIELDS) {
    if (field in old && (merged[field] === undefined || merged[field] === "")) {
      merged[field] = old[field];
    }
  }
  if (isOAuthTargetType(previous.type)) {
    const oauth = previous as OAuthBackupTargetConfig;
    if (merged.clientId === oauth.clientId) {
      merged.token = oauth.token;
      merged.account = oauth.account;
      if (oauth.type === "onedrive") {
        merged.driveId = oauth.driveId;
        merged.driveType = oauth.driveType;
      }
    } else {
      merged.token = "";
      merged.account = "";
      if (previous.type === "onedrive") {
        merged.driveId = "";
        merged.driveType = "";
      }
    }
  }
  return merged;
}

/** Ein Ziel ist nutzbar, sobald OAuth-Ziele verbunden sind. */
export function backupTargetReady(config: BackupTargetConfig): boolean {
  if (config.type === "onedrive") {
    return parseRcloneToken(config.token) !== null && config.driveId !== "" && config.driveType !== "";
  }
  if (isOAuthTargetType(config.type)) {
    return parseRcloneToken((config as OAuthBackupTargetConfig).token) !== null;
  }
  return true;
}

/** Übersetzt die Konfiguration in Ordner und rclone-Optionen für den Daemon. */
export function toDaemonBackupTarget(config: BackupTargetConfig): DaemonBackupTarget {
  switch (config.type) {
    case "local":
      return { type: "local", path: "", params: {} };
    case "s3": {
      const params: Record<string, string> = {
        provider: config.provider,
        access_key_id: config.accessKeyId,
        secret_access_key: config.secretAccessKey,
        // Der Bucket existiert; ohne diese Option bräuchte der Schlüssel auch das Recht, Buckets anzulegen.
        no_check_bucket: "true",
      };
      if (config.region !== "") {
        params.region = config.region;
      }
      if (config.endpoint !== "") {
        params.endpoint = config.endpoint;
      }
      return { type: "s3", path: [config.bucket, config.folder].filter(Boolean).join("/"), params };
    }
    case "sftp": {
      const params: Record<string, string> = {
        host: config.host,
        port: String(config.port),
        user: config.user,
        // Keine Shell-Befehle auf dem Zielserver (Prüfsummen bildet der Daemon selbst)
        shell_type: "none",
        disable_hashcheck: "true",
      };
      if (config.password !== "") {
        params.pass = config.password;
      }
      if (config.privateKey.trim() !== "") {
        params.key_pem = config.privateKey.trim();
      }
      return { type: "sftp", path: config.folder, params };
    }
    case "onedrive":
      return {
        type: "onedrive",
        path: config.folder,
        params: {
          client_id: config.clientId,
          client_secret: config.clientSecret,
          token: config.token,
          drive_id: config.driveId,
          drive_type: config.driveType,
        },
      };
    case "gdrive":
      return {
        type: "gdrive",
        path: config.folder,
        params: {
          client_id: config.clientId,
          client_secret: config.clientSecret,
          token: config.token,
          // Nur Dateien, die das Panel selbst angelegt hat
          scope: "drive.file",
        },
      };
    case "dropbox":
      return {
        type: "dropbox",
        path: config.folder,
        params: { client_id: config.clientId, client_secret: config.clientSecret, token: config.token },
      };
  }
}

/**
 * Übernimmt Optionen, die der Daemon nach einem Upload zurückmeldet. Angenommen wird nur ein gültiges,
 * erneuertes OAuth-Token; alles andere bleibt, wie der Admin es eingestellt hat.
 */
export function applyRefreshedParams(
  config: BackupTargetConfig,
  params: Record<string, string> | undefined,
): BackupTargetConfig | null {
  if (!params || !isOAuthTargetType(config.type)) {
    return null;
  }
  const token = params.token;
  if (token === undefined || parseRcloneToken(token) === null) {
    return null;
  }
  const oauth = config as OAuthBackupTargetConfig;
  if (token === oauth.token) {
    return null;
  }
  return { ...oauth, token };
}

/** Anzeige-Reihenfolge der Typen im Formular */
export const BACKUP_TARGET_TYPE_ORDER: readonly BackupTargetType[] = BACKUP_TARGET_TYPES;
