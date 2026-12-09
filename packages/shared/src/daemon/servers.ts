import { z } from "zod";
import { CONFIG_FILE_PARSERS, dockerImageSchema } from "../eggs/definition";

/**
 * Vertrag für Game-Server zwischen Panel und Daemon. Das Panel ist die Quelle der Wahrheit: Es schickt dem
 * Daemon die vollständige Konfiguration jedes Servers (PUT /api/servers/{uuid}); der Daemon speichert sie
 * und lädt beim Start alle Konfigurationen seiner Node über GET /api/remote/servers nach.
 * Die Laufzeit (Container, Zustand) kennt nur der Daemon.
 */

export const SERVER_POWER_STATES = ["offline", "starting", "running", "stopping"] as const;
export type ServerPowerState = (typeof SERVER_POWER_STATES)[number];

export const POWER_ACTIONS = ["start", "stop", "restart", "kill"] as const;
export type PowerAction = (typeof POWER_ACTIONS)[number];

/** Signale, die als Stoppbefehl erlaubt sind ("^C" in Eggs entspricht SIGINT). */
export const STOP_SIGNALS = ["SIGINT", "SIGTERM", "SIGKILL"] as const;

const envKey = z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,190}$/);
const ipv4or6 = z.union([z.ipv4(), z.ipv6()]);
const port = z.number().int().min(1).max(65_535);

export const daemonAllocationSchema = z.object({ ip: ipv4or6, port });
export type DaemonAllocation = z.infer<typeof daemonAllocationSchema>;

/** Eine Ersetzung in einer Konfigurationsdatei: Schlüssel (bzw. Zeilenanfang bei parser "file") → Wert. */
export const configReplacementSchema = z.object({
  match: z.string().min(1).max(512),
  /** Text mit Platzhaltern wie {{server.allocations.default.port}} oder {{env.MAX_PLAYERS}}. */
  value: z.string().max(65_535),
});

export const daemonConfigFileSchema = z.object({
  path: z.string().min(1).max(255),
  parser: z.enum(CONFIG_FILE_PARSERS),
  replace: z.array(configReplacementSchema).max(200),
});
export type DaemonConfigFile = z.infer<typeof daemonConfigFileSchema>;

/** Verbundenes GitHub-Repository (gitsync.Repo im Daemon); der Daemon holt es vor jedem Start. */
export const daemonGitRepoSchema = z.object({
  id: z.string().min(1).max(64),
  repository: z.string().regex(/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/[A-Za-z0-9._-]{1,100}$/),
  /** Leer = Standard-Branch */
  branch: z.string().max(255),
  /** Unterordner im Server-Verzeichnis, nie die Wurzel */
  path: z.string().min(1).max(255),
  /**
   * Nur dieser Ordner des Repositories wird übernommen (ab API-Version 5). Fehlt bei einem ganzen Repository,
   * damit ältere Daemons die Konfiguration weiter annehmen.
   */
  source: z.string().min(1).max(255).optional(),
  /** Leer = öffentliches Repository */
  token: z.string().max(512),
  /** Der Ordner spiegelt das Repository; andere Dateien darin werden entfernt */
  clean: z.boolean(),
});
export type DaemonGitRepo = z.infer<typeof daemonGitRepoSchema>;

export const daemonServerConfigSchema = z.object({
  uuid: z.uuid(),
  suspended: z.boolean(),
  image: dockerImageSchema,
  /** Startbefehl mit Platzhaltern {{NAME}}; das Image setzt sie aus den Umgebungsvariablen ein. */
  startup: z.string().min(1).max(10_000),
  /** Werte der Egg-Variablen. SERVER_MEMORY, SERVER_IP, SERVER_PORT, STARTUP und P_SERVER_* setzt der Daemon. */
  environment: z.record(envKey, z.string().max(65_535)),
  stop: z.discriminatedUnion("type", [
    z.object({ type: z.literal("command"), value: z.string().min(1).max(191) }),
    z.object({ type: z.literal("signal"), value: z.enum(STOP_SIGNALS) }),
  ]),
  /** Text in der Ausgabe, ab dem der Server als gestartet gilt; leer = sofort nach dem Start. */
  startupDone: z.array(z.string().min(1).max(512)).max(20),
  configFiles: z.array(daemonConfigFileSchema).max(50),
  limits: z.object({
    /** MiB */
    memory: z
      .number()
      .int()
      .min(0)
      .max(16 * 1024 * 1024),
    /** MiB; -1 unbegrenzt, 0 kein Swap */
    swap: z
      .number()
      .int()
      .min(-1)
      .max(16 * 1024 * 1024),
    /** MiB; 0 unbegrenzt */
    disk: z
      .number()
      .int()
      .min(0)
      .max(16 * 1024 * 1024),
    /** Blkio-Gewicht 10–1000 */
    io: z.number().int().min(10).max(1000),
    /** Prozent eines Threads; 0 unbegrenzt */
    cpu: z.number().int().min(0).max(100_000),
    /** CPU-Pinning im Docker-Format, z. B. "0-3" oder "1,3" */
    threads: z
      .string()
      .regex(/^\d+(-\d+)?(,\d+(-\d+)?)*$/)
      .max(64)
      .nullable(),
    oomKiller: z.boolean(),
  }),
  allocations: z.object({
    default: daemonAllocationSchema,
    /** Alle Allocations einschließlich der Standard-Allocation */
    mappings: z.array(daemonAllocationSchema).min(1).max(100),
  }),
  install: z.object({
    image: dockerImageSchema,
    entrypoint: z.string().min(1).max(64),
    script: z.string().max(1024 * 1024),
  }),
  crashRestart: z.object({
    enabled: z.boolean(),
    /** Höchstens so viele Neustarts in 10 Minuten */
    max: z.number().int().min(0).max(20),
  }),
  /** Gesperrte Dateien für Dateimanager und SFTP (Muster wie .gitignore, aus dem Egg) */
  fileDenylist: z.array(z.string().min(1).max(255)).max(200),
  /** Nur gesetzt, wenn Repositories verbunden sind (ältere Daemons lehnen unbekannte Felder ab) */
  git: z.array(daemonGitRepoSchema).max(10).optional(),
});
export type DaemonServerConfig = z.infer<typeof daemonServerConfigSchema>;

/** Laufzeitzustand eines Servers auf der Node. */
export const daemonServerStateSchema = z.object({
  uuid: z.uuid(),
  state: z.enum(SERVER_POWER_STATES),
  installing: z.boolean(),
  /** Ein Backup wird zurückgespielt: Start, Dateien und SFTP sind bis dahin gesperrt */
  restoring: z.boolean(),
  /** Transfer auf eine andere Node (Quelle) oder von dort (Ziel): Start, Dateien und SFTP ruhen */
  transferring: z.boolean().default(false),
  /** Gesperrt: der Daemon nimmt weder Start noch Befehle an */
  suspended: z.boolean(),
  /** Belegter Speicher des Volumes in Byte (Messung höchstens 60 s alt) */
  diskBytes: z.number().int().nonnegative(),
  /** Abstürze in den letzten 10 Minuten */
  crashes: z.number().int().nonnegative(),
  /** Exit-Code des letzten Container-Laufs */
  exitCode: z.number().int().nullable(),
  /** Grund, falls der letzte Start abgelehnt wurde oder der Server gestoppt wurde */
  lastError: z.string().max(500).nullable(),
});
export type DaemonServerState = z.infer<typeof daemonServerStateSchema>;

/** GET /api/servers */
export const daemonServerListSchema = z.object({ servers: z.array(daemonServerStateSchema).max(10_000) });

/** GET /api/servers/{uuid}: Zustand und die letzten Konsolenzeilen */
export const daemonServerDetailSchema = daemonServerStateSchema.extend({
  console: z.array(z.string().max(4096)).max(500),
});
export type DaemonServerDetail = z.infer<typeof daemonServerDetailSchema>;

/** GET /api/servers/{uuid}/install-log */
export const daemonInstallLogSchema = z.object({
  running: z.boolean(),
  lines: z.array(z.string().max(4096)).max(2000),
});
export type DaemonInstallLog = z.infer<typeof daemonInstallLogSchema>;

/** POST /api/servers/{uuid}/install */
export const installRequestSchema = z.object({ reinstall: z.boolean() });

/** POST /api/servers/{uuid}/power */
export const powerRequestSchema = z.object({ action: z.enum(POWER_ACTIONS) });

/** POST /api/servers/{uuid}/commands */
export const commandRequestSchema = z.object({ command: z.string().min(1).max(4000) });

/** Fehlercodes, die der Daemon bei Server-Aktionen liefert (HTTP 409 bzw. 404). */
export const DAEMON_SERVER_ERRORS = [
  "server_not_found",
  "server_installing",
  "server_restoring",
  "server_transferring",
  "server_suspended",
  "server_not_running",
  "server_running",
  "disk_exceeded",
  "docker_unavailable",
] as const;
export type DaemonServerErrorCode = (typeof DAEMON_SERVER_ERRORS)[number];

// ───────────────────────────── Daemon → Panel (/api/remote) ─────────────────────────────

export const REMOTE_SERVERS_PAGE_SIZE = 50;

/** GET /api/remote/servers?page=N */
export const remoteServerPageSchema = z.object({
  servers: z.array(daemonServerConfigSchema).max(REMOTE_SERVERS_PAGE_SIZE),
  page: z.number().int().positive(),
  totalPages: z.number().int().nonnegative(),
});
export type RemoteServerPage = z.infer<typeof remoteServerPageSchema>;

/** POST /api/remote/servers/{uuid}/install */
export const remoteInstallResultSchema = z.object({
  successful: z.boolean(),
  reinstall: z.boolean(),
});
export type RemoteInstallResult = z.infer<typeof remoteInstallResultSchema>;

/** POST /api/remote/servers/{uuid}/crash – der Daemon meldet einen Absturz. */
export const remoteCrashSchema = z.object({
  exitCode: z.number().int(),
  oomKilled: z.boolean(),
  /** Abstürze der letzten 10 Minuten, dieser eingeschlossen */
  crashes: z.number().int().min(1).max(1000),
  /** Sekunden bis zum automatischen Neustart; 0 = kein Neustart */
  restartIn: z.number().int().min(0).max(86_400),
  at: z.iso.datetime({ offset: true }),
});
export type RemoteCrash = z.infer<typeof remoteCrashSchema>;

/** POST /api/remote/servers/{uuid}/git – Ergebnis des GitHub-Abgleichs vor einem Start. */
export const remoteGitSyncSchema = z.object({
  results: z
    .array(
      z.object({
        id: z.string().min(1).max(64),
        /** Stand im Ordner; leer, wenn noch nie erfolgreich geholt */
        commit: z.union([z.literal(""), z.string().regex(/^[0-9a-f]{40}$/)]),
        /** In diesem Abgleich aktualisiert */
        changed: z.boolean(),
        /** Leer = erfolgreich */
        error: z.string().max(2000),
        at: z.iso.datetime({ offset: true }),
      }),
    )
    .max(10),
});
export type RemoteGitSync = z.infer<typeof remoteGitSyncSchema>;
