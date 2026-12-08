import { z } from "zod";
import { SERVER_PERMISSIONS, type ServerPermission } from "../permissions/server";
import { daemonServerStateSchema } from "./servers";

/**
 * Konsole, Live-Werte, Konsolen-Logs und Minutenwerte von Servern.
 *
 * Der Browser spricht für Konsole und Live-Werte direkt per WebSocket mit dem Daemon
 * (GET /api/servers/{uuid}/ws). Er meldet sich mit einem kurzlebigen JWT an, das das Panel mit Ed25519
 * signiert (server/daemon-token.ts); der Daemon kennt nur die öffentlichen Schlüssel (GET /api/remote/keys).
 * Gegenstück im Daemon: daemon/internal/api/websocket.go, Beispiele in daemon/testdata/contract/ws-messages.json.
 */

const bytes = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const line = z.string().max(16_384);

/** Höchstlaufzeit eines Tokens, die der Daemon annimmt; das Panel stellt kürzere aus. */
export const DAEMON_TOKEN_MAX_LIFETIME_SECONDS = 15 * 60;
export const DAEMON_TOKEN_LIFETIME_SECONDS = 10 * 60;

/** Live-Werte eines laufenden Servers. cpu ist Prozent eines Kerns (200 = zwei Kerne voll). */
export const daemonServerStatsSchema = z.object({
  cpu: z.number().nonnegative().max(100_000),
  memoryBytes: bytes,
  memoryLimitBytes: bytes,
  /** Zählerstände seit dem Start des Containers */
  netRxBytes: bytes,
  netTxBytes: bytes,
  diskBytes: bytes,
  uptimeSeconds: z.number().int().nonnegative(),
});
export type DaemonServerStats = z.infer<typeof daemonServerStatsSchema>;

const permissionList = z.array(z.string().max(64)).max(SERVER_PERMISSIONS.length);

/** Nachrichten des Daemons an den Browser. */
export const wsServerMessageSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("ready"),
    permissions: permissionList,
    expiresAt: z.iso.datetime(),
    status: daemonServerStateSchema,
    stats: daemonServerStatsSchema.nullable(),
    /** null ohne control.console.read */
    console: z.array(line).max(500).nullable(),
    install: z.array(line).max(2000).nullable(),
  }),
  z.object({ type: z.literal("console"), lines: z.array(line).max(500) }),
  z.object({ type: z.literal("install"), lines: z.array(line).max(500) }),
  z.object({ type: z.literal("status"), status: daemonServerStateSchema }),
  z.object({ type: z.literal("stats"), stats: daemonServerStatsSchema }),
  z.object({ type: z.literal("auth_ok"), permissions: permissionList, expiresAt: z.iso.datetime() }),
  /** Kommt 60 s vor Ablauf; der Browser holt dann ein neues Token und schickt es als "auth". */
  z.object({ type: z.literal("token_expiring"), expiresAt: z.iso.datetime() }),
  z.object({ type: z.literal("error"), code: z.string().max(64), message: z.string().max(1000) }),
]);
export type WsServerMessage = z.infer<typeof wsServerMessageSchema>;

export const CONSOLE_COMMAND_MAX_LENGTH = 4000;

/** Nachrichten des Browsers. Die erste muss "auth" sein (innerhalb von 10 s). */
export const wsClientMessageSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("auth"), token: z.string().min(1).max(8192) }),
  z.object({
    type: z.literal("command"),
    command: z
      .string()
      .min(1)
      .max(CONSOLE_COMMAND_MAX_LENGTH)
      .regex(/^[^\r\n]*$/),
  }),
]);
export type WsClientMessage = z.infer<typeof wsClientMessageSchema>;

/** Close-Codes, mit denen der Daemon die Verbindung beendet. */
export const WS_CLOSE_CODES = {
  authFailed: 4001,
  tokenExpired: 4002,
  tokenRevoked: 4003,
  serverDeleted: 4004,
  suspended: 4005,
  lagging: 4008,
  goingAway: 1001,
} as const;

/** Fehlercodes in "error"-Nachrichten (zusätzlich die Codes aus DAEMON_SERVER_ERRORS). */
export const WS_ERROR_CODES = [
  "forbidden",
  "invalid_command",
  "rate_limited",
  "command_failed",
  "invalid_message",
] as const;

/** Rechte, die ins Token geschrieben werden; der Daemon prüft nur die Konsolenrechte. */
export const DAEMON_TOKEN_PERMISSIONS: readonly ServerPermission[] = [
  "control.console.read",
  "control.console.write",
];

/** Inhalt der Tokens (Claims in daemon/internal/token). */
export const DAEMON_TOKEN_PURPOSES = ["console", "upload", "download", "backup", "transfer"] as const;
export type DaemonTokenPurpose = (typeof DAEMON_TOKEN_PURPOSES)[number];

export const daemonTokenClaimsSchema = z.object({
  iss: z.string().min(1).max(255),
  sub: z.string().min(1).max(64),
  aud: z.uuid(),
  server_uuid: z.uuid(),
  permissions: permissionList,
  jti: z.string().min(1).max(64),
  iat: z.number().int().positive(),
  exp: z.number().int().positive(),
  /**
   * Ein Token gilt nur für einen Zweck: Konsole, Upload in einen Ordner, Download einer Datei oder eines Backups,
   * Annahme eines Transfers von einer anderen Node (aud ist dann die Ziel-Node).
   */
  purpose: z.enum(DAEMON_TOKEN_PURPOSES),
  /** Upload: Zielordner, Download: Datei (Schreibweise für Nutzer), Backup: UUID des Backups */
  path: z.string().min(1).max(4096).optional(),
});
export type DaemonTokenClaims = z.infer<typeof daemonTokenClaimsSchema>;

/** POST /api/servers/{uuid}/ws/revoke – leere Liste sperrt alle Nutzer. */
export const wsRevokeRequestSchema = z.object({ users: z.array(z.string().min(1).max(64)).max(1000) });

// ───────────────────────────── Konsolen-Logs ─────────────────────────────

/** Ein Log pro Tag (Zeitzone der Node). */
export const LOG_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
export const DAEMON_MAX_LOG_LINES = 5000;
export const LOG_QUERY_MAX_LENGTH = 200;
/** Präfixe in Konsolen-Logs: Zeilen des Daemons und der Installation. */
export const LOG_SYSTEM_PREFIX = "[GSP] ";
export const LOG_INSTALL_PREFIX = "[Installation] ";

const logDate = z.string().regex(LOG_DATE_PATTERN);

/** GET /api/servers/{uuid}/logs – neueste zuerst */
export const daemonLogListSchema = z.object({
  files: z.array(z.object({ date: logDate, size: bytes, compressed: z.boolean() })).max(400),
});
export type DaemonLogList = z.infer<typeof daemonLogListSchema>;

/** GET /api/servers/{uuid}/logs/{date}?q=&system=1&limit= – die letzten passenden Zeilen ("HH:MM:SS text") */
export const daemonLogPageSchema = z.object({
  date: logDate,
  lines: z.array(line).max(DAEMON_MAX_LOG_LINES),
  /** Zahl aller passenden Zeilen; truncated, wenn mehr als lines */
  matches: z.number().int().nonnegative(),
  truncated: z.boolean(),
});
export type DaemonLogPage = z.infer<typeof daemonLogPageSchema>;

// ───────────────────────────── Minutenwerte ─────────────────────────────

/** Minutenmittel eines Servers; netRx/netTx sind die in dieser Minute übertragenen Byte. */
export const daemonServerMetricSampleSchema = z.object({
  ts: z.iso.datetime(),
  cpu: z.number().nonnegative().max(100_000),
  memUsed: bytes,
  diskUsed: bytes,
  netRx: bytes,
  netTx: bytes,
});
export type DaemonServerMetricSample = z.infer<typeof daemonServerMetricSampleSchema>;

/** GET /api/metrics/servers?since=<ISO> – Werte aller Server der Node mit ts > since. */
export const daemonServerMetricsSchema = z.object({
  intervalSeconds: z.literal(60),
  servers: z.record(z.uuid(), z.array(daemonServerMetricSampleSchema).max(24 * 60)),
});
export type DaemonServerMetrics = z.infer<typeof daemonServerMetricsSchema>;

// ───────────────────────────── Daemon → Panel (/api/remote) ─────────────────────────────

/** GET /api/remote/keys – öffentliche Ed25519-Schlüssel (32 Byte, base64url). */
export const remoteKeysSchema = z.object({
  keys: z
    .array(
      z.object({
        kid: z.string().min(1).max(64),
        publicKey: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
      }),
    )
    .min(1)
    .max(10),
});
export type RemoteKeys = z.infer<typeof remoteKeysSchema>;

/** Aktionen, die der Daemon für das Aktivitätsprotokoll meldet. */
export const REMOTE_ACTIVITY_EVENTS = [
  "server:console.command",
  "server:file.upload",
  "server:file.download",
  "server:sftp.write",
  "server:sftp.rename",
  "server:sftp.delete",
  "server:sftp.create-directory",
  "server:backup.download",
] as const;
export const REMOTE_ACTIVITY_BATCH_SIZE = 100;

/** POST /api/remote/activity */
export const remoteActivitySchema = z.object({
  events: z
    .array(
      z.object({
        event: z.enum(REMOTE_ACTIVITY_EVENTS),
        server: z.uuid(),
        user: z.string().min(1).max(64),
        ip: z.string().max(45),
        at: z.iso.datetime({ offset: true }),
        properties: z.record(z.string().max(64), z.string().max(1000)),
      }),
    )
    .min(1)
    .max(REMOTE_ACTIVITY_BATCH_SIZE),
});
export type RemoteActivity = z.infer<typeof remoteActivitySchema>;
