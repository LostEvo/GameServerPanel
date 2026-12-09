import { z } from "zod";
import { serverPermissionSchema } from "../permissions/server";

/**
 * Vertrag für Dateimanager, Uploads, Downloads und SFTP zwischen Panel, Browser und Daemon.
 *
 * - Das Panel ruft die Datei-Endpunkte des Daemons mit dem Node-Token auf und prüft vorher die Rechte.
 * - Uploads und Downloads laufen direkt zwischen Browser und Daemon, mit einem Token des Panels
 *   (purpose "upload" bzw. "download"); Download-Tokens gelten genau einmal.
 * - SFTP-Anmeldungen prüft der Daemon über POST /api/remote/sftp/auth beim Panel.
 */

/** Größte Datei, die der Editor öffnet und speichert. */
export const EDITOR_MAX_BYTES = 5 * 1024 * 1024;
/** Größe eines Upload-Teilstücks. */
export const UPLOAD_CHUNK_BYTES = 8 * 1024 * 1024;
/** Höchstens so viele Einträge zeigt eine Ordnerliste. */
export const FILE_LIST_MAX_ENTRIES = 10_000;
/** Höchstens so viele Einträge verarbeitet eine Sammelanfrage (Löschen, Verschieben, Rechte). */
export const FILE_BATCH_MAX_ITEMS = 500;
export const FILE_PATH_MAX_LENGTH = 4096;
export const FILE_NAME_MAX_LENGTH = 255;

export const ARCHIVE_FORMATS = ["zip", "tar.gz"] as const;
export type ArchiveFormat = (typeof ARCHIVE_FORMATS)[number];
/** Endungen, die der Daemon entpacken kann. */
export const EXTRACTABLE_EXTENSIONS = [".zip", ".tar", ".tar.gz", ".tgz", ".tar.bz2", ".tbz2"] as const;

export const FILE_JOB_KINDS = ["compress", "decompress", "pull", "sftp"] as const;
export const FILE_JOB_STATUSES = ["running", "completed", "failed", "canceled"] as const;
export type FileJobStatus = (typeof FILE_JOB_STATUSES)[number];

/** Fehlercodes der Datei-Endpunkte (zusätzlich zu server_* aus dem Server-Vertrag). */
export const FILE_ERROR_CODES = [
  "invalid_path",
  "file_not_found",
  "file_exists",
  "not_a_directory",
  "is_a_directory",
  "not_a_file",
  "file_denied",
  "root_protected",
  "into_itself",
  "file_too_large",
  "file_binary",
  "disk_exceeded",
  "invalid_archive",
  "too_many_jobs",
  "job_not_found",
  "invalid_mode",
  "invalid_url",
  "sftp_failed",
] as const;
export type FileErrorCode = (typeof FILE_ERROR_CODES)[number];

/** Pfad, wie Nutzer ihn sehen: beginnt mit "/", ohne Nullbytes. */
export const filePathSchema = z
  .string()
  .min(1)
  .max(FILE_PATH_MAX_LENGTH)
  .refine((value) => value.startsWith("/") && !value.includes("\0"), "Ungültiger Pfad");

/** Einzelner Name ohne Schrägstrich. */
export const fileNameSchema = z
  .string()
  .trim()
  .min(1)
  .max(FILE_NAME_MAX_LENGTH)
  .refine((value) => value !== "." && value !== ".." && !/[/\\\0]/.test(value), "Ungültiger Name");

export const filePermissionsSchema = z.string().regex(/^[0-7]{3}$/);

export const daemonFileEntrySchema = z.object({
  name: z.string().min(1).max(FILE_NAME_MAX_LENGTH),
  /** Bei Symlinks der Typ des Ziels; "other" bei toten Links, Zielen außerhalb und Sonderdateien. */
  type: z.enum(["file", "directory", "other"]),
  symlink: z.boolean(),
  size: z.number().int().nonnegative(),
  /** z. B. "-rw-r--r--" */
  mode: z.string().max(16),
  permissions: filePermissionsSchema,
  modifiedAt: z.iso.datetime({ offset: true }),
  /** Durch die Denylist des Eggs gesperrt */
  denied: z.boolean(),
});
export type DaemonFileEntry = z.infer<typeof daemonFileEntrySchema>;

/** GET /api/servers/{uuid}/files/list?path= */
export const daemonFileListSchema = z.object({
  path: filePathSchema,
  entries: z.array(daemonFileEntrySchema).max(FILE_LIST_MAX_ENTRIES),
  truncated: z.boolean(),
});
export type DaemonFileList = z.infer<typeof daemonFileListSchema>;

const fileErrorSchema = z.object({ error: z.string().max(64), message: z.string().max(1000) });

/** Antwort auf Umbenennen, Löschen und Rechte ändern: ein Ergebnis je Eintrag. */
export const daemonFileBatchSchema = z.object({
  results: z
    .array(z.object({ path: z.string().max(FILE_PATH_MAX_LENGTH), error: fileErrorSchema.nullable() }))
    .max(FILE_BATCH_MAX_ITEMS),
});
export type DaemonFileBatch = z.infer<typeof daemonFileBatchSchema>;

export const daemonFileJobSchema = z.object({
  id: z.string().min(1).max(64),
  kind: z.enum(FILE_JOB_KINDS),
  status: z.enum(FILE_JOB_STATUSES),
  source: z.string().max(4096),
  target: z.string().max(FILE_PATH_MAX_LENGTH),
  done: z.number().int().nonnegative(),
  /** 0 = unbekannt */
  total: z.number().int().nonnegative(),
  skipped: z.number().int().nonnegative(),
  errorCode: z.string().max(64).nullable(),
  error: z.string().max(1000).nullable(),
  startedAt: z.iso.datetime({ offset: true }),
  finishedAt: z.iso.datetime({ offset: true }).nullable(),
});
export type DaemonFileJob = z.infer<typeof daemonFileJobSchema>;

/** GET /api/servers/{uuid}/files/jobs */
export const daemonFileJobListSchema = z.object({ jobs: z.array(daemonFileJobSchema).max(100) });

/** Antworten der Upload-Endpunkte (Browser ↔ Daemon). */
export const daemonUploadStateSchema = z.object({
  id: z.string().min(1).max(64),
  path: filePathSchema,
  size: z.number().int().nonnegative(),
  offset: z.number().int().nonnegative(),
  chunkSize: z.number().int().positive(),
  complete: z.boolean(),
  entry: daemonFileEntrySchema.nullable(),
});
export type DaemonUploadState = z.infer<typeof daemonUploadStateSchema>;

// ───────────────────────────── Anfragen an die Panel-Routen ─────────────────────────────

const pathList = z.array(filePathSchema).min(1).max(FILE_BATCH_MAX_ITEMS);

export const fileRenameRequestSchema = z.object({
  items: z
    .array(z.object({ from: filePathSchema, to: filePathSchema }))
    .min(1)
    .max(FILE_BATCH_MAX_ITEMS),
});
export const fileCopyRequestSchema = z.object({ from: filePathSchema, to: filePathSchema });
export const fileDeleteRequestSchema = z.object({ paths: pathList });
export const fileChmodRequestSchema = z.object({
  items: z
    .array(z.object({ path: filePathSchema, mode: filePermissionsSchema }))
    .min(1)
    .max(FILE_BATCH_MAX_ITEMS),
});
export const fileCreateFolderRequestSchema = z.object({ path: filePathSchema });
export const fileCompressRequestSchema = z.object({
  root: filePathSchema,
  files: z.array(fileNameSchema).min(1).max(FILE_BATCH_MAX_ITEMS),
  format: z.enum(ARCHIVE_FORMATS),
});
export const fileDecompressRequestSchema = z.object({ path: filePathSchema, destination: filePathSchema });
export const filePullRequestSchema = z.object({
  url: z.url({ protocol: /^https?$/ }).max(2048),
  directory: filePathSchema,
  /** Leer: Name aus der Antwort oder der Adresse */
  name: z.union([fileNameSchema, z.literal("")]),
});

/** Standard-Port von SFTP bei PufferPanel (bei Pterodactyl/Pelican/Wings: 2022). */
export const PUFFERPANEL_SFTP_PORT = 5657;

/**
 * POST /api/servers/{shortId}/files/sftp-import (Panel) bzw. /files/sftp-import (Daemon): holt einen Ordner
 * von einem anderen Server per SFTP. Zugangsdaten gehen nur an den Daemon und werden nicht gespeichert.
 */
export const fileSftpImportRequestSchema = z
  .object({
    host: z
      .string()
      .trim()
      .min(1)
      .max(253)
      .regex(/^[A-Za-z0-9._:-]+$/),
    port: z.number().int().min(1).max(65_535),
    username: z.string().min(1).max(255),
    password: z.string().max(1024),
    privateKey: z.string().max(16_384),
    /** Ordner auf dem entfernten Server; leer = Startordner der Anmeldung */
    path: z
      .string()
      .max(FILE_PATH_MAX_LENGTH)
      .refine((value) => !value.includes("\0")),
    /** Erwarteter Host-Schlüssel ("SHA256:…"), leer = jeder */
    hostKey: z.union([z.literal(""), z.string().regex(/^SHA256:[A-Za-z0-9+/]{43}=?$/)]),
    directory: filePathSchema,
  })
  .refine((value) => value.password !== "" || value.privateKey !== "", { path: ["password"] });
export type FileSftpImportRequest = z.infer<typeof fileSftpImportRequestSchema>;

/** POST /api/servers/{shortId}/files/upload-token und /download-token im Panel */
export const fileUploadTokenRequestSchema = z.object({ directory: filePathSchema });
export const fileDownloadTokenRequestSchema = z.object({ path: filePathSchema });
export const fileTransferTokenSchema = z.object({
  /** Basisadresse des Daemons, z. B. https://node1.example.com:8443 */
  url: z.url(),
  serverUuid: z.uuid(),
  token: z.string().min(1).max(8192),
  expiresAt: z.iso.datetime({ offset: true }),
});
export type FileTransferToken = z.infer<typeof fileTransferTokenSchema>;

// ───────────────────────────── SFTP ─────────────────────────────

/** Benutzername für SFTP: "<benutzername>.<shortId>" (klein geschrieben vergleichen) */
export const SFTP_USERNAME_PATTERN = /^([a-z0-9][a-z0-9_-]{0,31})\.([a-f0-9]{8})$/;

/** POST /api/remote/sftp/auth (Daemon → Panel) */
export const sftpAuthRequestSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("password"),
    username: z.string().min(1).max(200),
    password: z.string().min(1).max(1024),
    ip: z.string().max(45),
  }),
  z.object({
    type: z.literal("public_key"),
    username: z.string().min(1).max(200),
    publicKey: z.string().min(1).max(16_384),
    ip: z.string().max(45),
  }),
]);
export type SftpAuthRequest = z.infer<typeof sftpAuthRequestSchema>;

export const sftpAuthResponseSchema = z.object({
  server: z.uuid(),
  user: z.string().min(1).max(64),
  permissions: z.array(serverPermissionSchema),
});
export type SftpAuthResponse = z.infer<typeof sftpAuthResponseSchema>;
