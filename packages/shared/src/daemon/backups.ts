import { z } from "zod";

/**
 * Backups zwischen Panel und Daemon (daemon/internal/backup):
 *
 * - Panel → Daemon: POST /api/servers/{uuid}/backups { backup } startet ein Backup, POST …/{backup}/restore
 *   { truncate } spielt es zurück, DELETE …/{backup} löscht es beim Ziel, GET …/backups liefert den
 *   laufenden Auftrag. Der Download läuft im Browser mit einem Einmal-Token (purpose "backup").
 * - Daemon → Panel: GET /api/remote/backups/{uuid} liefert Ziel und Ausnahmen, POST …/{uuid} meldet das
 *   Ergebnis, POST …/{uuid}/restore das Ergebnis der Wiederherstellung und POST …/{uuid}/target erneuerte
 *   OAuth-Tokens des Ziels.
 */

/** Zieltypen, wie der Daemon sie erwartet (in der Datenbank groß geschrieben) */
export const BACKUP_TARGET_TYPES = ["local", "s3", "sftp", "onedrive", "gdrive", "dropbox"] as const;
export type BackupTargetType = (typeof BACKUP_TARGET_TYPES)[number];

export const BACKUP_JOB_KINDS = ["create", "restore"] as const;

export const daemonBackupJobSchema = z.object({
  backup: z.uuid(),
  kind: z.enum(BACKUP_JOB_KINDS),
  /** Verarbeitete Bytes (beim Anlegen: gelesene Bytes des Volumes) */
  done: z.number().int().nonnegative(),
  /** Gesamtgröße, 0 wenn unbekannt */
  total: z.number().int().nonnegative(),
  startedAt: z.iso.datetime({ offset: true }),
});
export type DaemonBackupJob = z.infer<typeof daemonBackupJobSchema>;

/** GET /api/servers/{uuid}/backups: höchstens ein laufender Auftrag pro Server */
export const daemonBackupJobListSchema = z.object({ jobs: z.array(daemonBackupJobSchema).max(10) });

/** Name einer rclone-Option: nur Kleinbuchstaben, Ziffern und Unterstrich */
export const rcloneParamNameSchema = z.string().regex(/^[a-z][a-z0-9_]{0,63}$/);
const rcloneParamsSchema = z.record(rcloneParamNameSchema, z.string().max(16_384));

/** Ziel, wie es der Daemon bekommt: Typ, Ordner beim Ziel (S3: "bucket/ordner") und rclone-Optionen */
export const daemonBackupTargetSchema = z.object({
  type: z.enum(BACKUP_TARGET_TYPES),
  path: z.string().max(1024),
  params: rcloneParamsSchema,
});
export type DaemonBackupTarget = z.infer<typeof daemonBackupTargetSchema>;

export const BACKUP_IGNORE_MAX_LINES = 100;
export const BACKUP_IGNORE_LINE_MAX_LENGTH = 255;

/** GET /api/remote/backups/{uuid} */
export const remoteBackupDetailsSchema = z.object({
  uuid: z.uuid(),
  /** UUID des Servers; der Daemon prüft, dass das Backup zu diesem Server gehört */
  server: z.uuid(),
  /** Ausnahmen wie in .gitignore, relativ zum Volume */
  ignore: z.array(z.string().min(1).max(BACKUP_IGNORE_LINE_MAX_LENGTH)).max(BACKUP_IGNORE_MAX_LINES),
  /** "sha256:<hex>" nach dem Anlegen, sonst leer; beim Zurückspielen geprüft */
  checksum: z.string().max(128),
  target: daemonBackupTargetSchema,
});
export type RemoteBackupDetails = z.infer<typeof remoteBackupDetailsSchema>;

export const backupChecksumSchema = z.string().regex(/^sha256:[0-9a-f]{64}$/);

/** POST /api/remote/backups/{uuid} */
export const remoteBackupResultSchema = z.object({
  successful: z.boolean(),
  checksum: backupChecksumSchema.optional(),
  bytes: z.number().int().nonnegative(),
  error: z.string().max(2000).optional(),
  params: rcloneParamsSchema.optional(),
});
export type RemoteBackupResult = z.infer<typeof remoteBackupResultSchema>;

/** POST /api/remote/backups/{uuid}/restore */
export const remoteRestoreResultSchema = z.object({
  successful: z.boolean(),
  error: z.string().max(2000).optional(),
  /** Einträge, die beim Entpacken übersprungen wurden (z. B. ungültige Pfade) */
  skipped: z.number().int().nonnegative(),
  params: rcloneParamsSchema.optional(),
});
export type RemoteRestoreResult = z.infer<typeof remoteRestoreResultSchema>;

/** POST /api/remote/backups/{uuid}/target */
export const remoteBackupTargetUpdateSchema = z.object({ params: rcloneParamsSchema });

/** Fehlercodes der Backup-Endpunkte des Daemons */
export const DAEMON_BACKUP_ERRORS = [
  "backup_running",
  "backup_restoring",
  "backup_not_found",
  "backup_missing",
  "backup_target_failed",
  "backups_disabled",
  "panel_unavailable",
] as const;
export type DaemonBackupErrorCode = (typeof DAEMON_BACKUP_ERRORS)[number];
