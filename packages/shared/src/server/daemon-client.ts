import { z } from "zod";
import {
  daemonInstallLogSchema,
  daemonServerDetailSchema,
  daemonServerListSchema,
  daemonServerStateSchema,
  type DaemonInstallLog,
  type DaemonServerConfig,
  type DaemonServerDetail,
  type DaemonServerState,
  type PowerAction,
} from "../daemon/servers";
import {
  daemonLogListSchema,
  daemonLogPageSchema,
  daemonServerMetricsSchema,
  LOG_DATE_PATTERN,
  type DaemonLogList,
  type DaemonLogPage,
  type DaemonServerMetrics,
} from "../daemon/console";
import {
  daemonFileBatchSchema,
  daemonFileEntrySchema,
  daemonFileJobListSchema,
  daemonFileJobSchema,
  daemonFileListSchema,
  EDITOR_MAX_BYTES,
  type ArchiveFormat,
  type DaemonFileBatch,
  type DaemonFileEntry,
  type DaemonFileJob,
  type FileSftpImportRequest,
  type DaemonFileList,
} from "../daemon/files";
import {
  daemonImportStatusSchema,
  type DaemonImportDirection,
  type DaemonImportStatus,
} from "../daemon/imports";
import { daemonBackupJobListSchema, type DaemonBackupJob } from "../daemon/backups";
import { daemonUpdateInfoSchema, type DaemonManifest, type DaemonUpdateInfo } from "../daemon/updates";
import {
  daemonTransferStatusSchema,
  type DaemonTransferSend,
  type DaemonTransferStatus,
} from "../daemon/transfers";
import {
  DAEMON_API_VERSION,
  DAEMON_API_VERSION_HEADER,
  daemonCompatibility,
  daemonMetricsSchema,
  daemonSystemSchema,
  type DaemonMetrics,
  type DaemonSystemInfo,
} from "../daemon/protocol";

/** Was Panel und Worker brauchen, um einen Daemon anzusprechen. Der Token ist bereits entschlüsselt. */
export interface DaemonTarget {
  scheme: "http" | "https";
  fqdn: string;
  daemonPort: number;
  tokenId: string;
  token: string;
}

export type DaemonErrorKind =
  | "unreachable"
  | "timeout"
  | "unauthorized"
  | "http"
  | "invalid_response"
  /** Der Daemon spricht eine ältere API-Version als das Panel */
  | "daemon_outdated"
  /** Der Daemon ist neuer als das Panel */
  | "panel_outdated";

export class DaemonError extends Error {
  readonly kind: DaemonErrorKind;
  readonly status: number | null;
  /** Fehlercode aus der Antwort des Daemons, z. B. "server_installing" */
  readonly code: string | null;

  constructor(
    kind: DaemonErrorKind,
    message: string,
    status: number | null = null,
    code: string | null = null,
  ) {
    super(message);
    this.name = "DaemonError";
    this.kind = kind;
    this.status = status;
    this.code = code;
  }
}

export function daemonBaseUrl(target: Pick<DaemonTarget, "scheme" | "fqdn" | "daemonPort">): string {
  const host = target.fqdn.includes(":") ? `[${target.fqdn}]` : target.fqdn;
  return `${target.scheme}://${host}:${target.daemonPort}`;
}

export interface DaemonRequestOptions {
  timeoutMs?: number;
  /** Für Tests austauschbar */
  fetchImpl?: typeof fetch;
}

const errorBodySchema = z.object({ error: z.string().max(64), message: z.string().max(1000) });

/** Inhalt, der unverändert (nicht als JSON) an den Daemon geht, z. B. Dateiinhalte aus dem Editor. */
export class RawBody {
  constructor(
    readonly data: string,
    readonly contentType: string,
  ) {}
}

async function send(
  target: DaemonTarget,
  method: "GET" | "POST" | "PUT" | "DELETE",
  path: string,
  body: unknown,
  options: DaemonRequestOptions,
): Promise<Response> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const headers: Record<string, string> = {
    Authorization: `Bearer ${target.tokenId}.${target.token}`,
    Accept: "application/json",
  };
  let payload: string | undefined;
  if (body instanceof RawBody) {
    headers["Content-Type"] = body.contentType;
    payload = body.data;
  } else if (body !== undefined) {
    headers["Content-Type"] = "application/json";
    payload = JSON.stringify(body);
  }
  let response: Response;
  try {
    response = await fetchImpl(`${daemonBaseUrl(target)}${path}`, {
      method,
      headers,
      body: payload,
      signal: AbortSignal.timeout(options.timeoutMs ?? 5000),
      redirect: "error",
    });
  } catch (error) {
    if (error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError")) {
      throw new DaemonError("timeout", "Zeitüberschreitung beim Verbinden mit dem Daemon.");
    }
    const cause =
      error instanceof Error && error.cause instanceof Error ? error.cause.message : String(error);
    throw new DaemonError("unreachable", cause);
  }
  // Nur 401 heißt "Node-Token abgelehnt"; 403 nutzt der Daemon für gesperrte Dateien (file_denied).
  if (response.status === 401) {
    throw new DaemonError("unauthorized", "Der Daemon hat den Node-Token abgelehnt.", response.status);
  }
  if (!response.ok) {
    let code: string | null = null;
    let message = `Der Daemon antwortete mit HTTP ${response.status}.`;
    try {
      const parsed = errorBodySchema.safeParse(await response.json());
      if (parsed.success) {
        code = parsed.data.error;
        message = parsed.data.message;
      }
    } catch {
      // kein JSON: allgemeine Meldung behalten
    }
    // Unbekannter Endpunkt oder Methode: bei einem älteren Daemon die eigentliche Ursache melden
    if ((response.status === 404 && (code === null || code === "not_found")) || response.status === 405) {
      const mismatch = daemonVersionError(response);
      if (mismatch) {
        throw mismatch;
      }
    }
    throw new DaemonError("http", message, response.status, code);
  }
  return response;
}

/** API-Version aus dem Antwort-Header; null, wenn er fehlt (Daemons vor API-Version 2). */
export function daemonApiVersionOf(response: Response): number | null {
  const value = response.headers.get(DAEMON_API_VERSION_HEADER);
  if (!value || !/^\d{1,4}$/.test(value)) {
    return null;
  }
  return Number(value);
}

/**
 * Fehler für einen Daemon mit anderer API-Version, sonst null. Wird nur geprüft, wenn eine Antwort nicht
 * passt: Ein älterer Daemon beantwortet viele Anfragen weiterhin richtig.
 */
export function daemonVersionError(response: Response): DaemonError | null {
  const version = daemonApiVersionOf(response);
  switch (daemonCompatibility(version)) {
    case "ok":
      return null;
    case "daemon_outdated":
      return new DaemonError(
        "daemon_outdated",
        `Der Daemon ist veraltet (API-Version ${version ?? 1}, das Panel braucht ${DAEMON_API_VERSION}).`,
        response.status,
      );
    case "panel_outdated":
      return new DaemonError(
        "panel_outdated",
        `Der Daemon ist neuer als das Panel (API-Version ${version ?? 1}, das Panel kennt ${DAEMON_API_VERSION}).`,
        response.status,
      );
  }
}

async function parseBody<T extends z.ZodType>(response: Response, schema: T): Promise<z.output<T>> {
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    throw (
      daemonVersionError(response) ??
      new DaemonError("invalid_response", "Die Antwort des Daemons ist kein JSON.", response.status)
    );
  }
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    throw (
      daemonVersionError(response) ??
      new DaemonError(
        "invalid_response",
        "Die Antwort des Daemons hat ein unerwartetes Format.",
        response.status,
      )
    );
  }
  return parsed.data;
}

/** GET-Anfrage an den Daemon; die Antwort wird gegen das Schema geprüft. */
export async function daemonGet<T extends z.ZodType>(
  target: DaemonTarget,
  path: string,
  schema: T,
  options: DaemonRequestOptions = {},
): Promise<z.output<T>> {
  return parseBody(await send(target, "GET", path, undefined, options), schema);
}

/** Schreibende Anfrage; mit Schema wird die Antwort geprüft, sonst verworfen. */
export async function daemonSend<T extends z.ZodType>(
  target: DaemonTarget,
  method: "POST" | "PUT" | "DELETE",
  path: string,
  body: unknown,
  schema: T | null,
  options: DaemonRequestOptions = {},
): Promise<z.output<T> | null> {
  const response = await send(target, method, path, body, options);
  if (!schema) {
    await response.body?.cancel();
    return null;
  }
  return parseBody(response, schema);
}

export function fetchDaemonSystem(
  target: DaemonTarget,
  options?: DaemonRequestOptions,
): Promise<DaemonSystemInfo> {
  return daemonGet(target, "/api/system", daemonSystemSchema, options);
}

/** Stand des Updates auf der Node (GET /api/update). */
export function fetchDaemonUpdate(
  target: DaemonTarget,
  options?: DaemonRequestOptions,
): Promise<DaemonUpdateInfo> {
  return daemonGet(target, "/api/update", daemonUpdateInfoSchema, options);
}

/** Startet das Update; die Node lädt die Binary im Hintergrund vom Panel. */
export async function startDaemonUpdate(
  target: DaemonTarget,
  manifest: DaemonManifest,
  options?: DaemonRequestOptions,
): Promise<DaemonUpdateInfo> {
  const info = await daemonSend(target, "POST", "/api/update", manifest, daemonUpdateInfoSchema, options);
  if (!info) {
    throw new Error("Antwort ohne Inhalt");
  }
  return info;
}

export function fetchDaemonMetrics(
  target: DaemonTarget,
  since: Date,
  options?: DaemonRequestOptions,
): Promise<DaemonMetrics> {
  return daemonGet(
    target,
    `/api/metrics?since=${encodeURIComponent(since.toISOString())}`,
    daemonMetricsSchema,
    options,
  );
}

const serverPath = (uuid: string) => `/api/servers/${encodeURIComponent(uuid)}`;

/** Legt einen Server auf der Node an oder aktualisiert seine Konfiguration. */
export async function putDaemonServer(
  target: DaemonTarget,
  config: DaemonServerConfig,
  options?: DaemonRequestOptions,
): Promise<DaemonServerState> {
  const state = await daemonSend(
    target,
    "PUT",
    serverPath(config.uuid),
    config,
    daemonServerStateSchema,
    options,
  );
  if (!state) {
    throw new DaemonError("invalid_response", "Leere Antwort des Daemons.");
  }
  return state;
}

/** Stoppt den Server hart und löscht Container und Dateien. */
export async function deleteDaemonServer(
  target: DaemonTarget,
  uuid: string,
  options?: DaemonRequestOptions,
): Promise<void> {
  await daemonSend(target, "DELETE", serverPath(uuid), undefined, null, { timeoutMs: 60_000, ...options });
}

/**
 * Startet die (Neu-)Installation; das Ergebnis meldet der Daemon über /api/remote. reinstall wird im
 * Ergebnis zurückgegeben, damit das Panel Erst- und Neuinstallation unterscheiden kann.
 */
export async function installDaemonServer(
  target: DaemonTarget,
  uuid: string,
  reinstall: boolean,
  options?: DaemonRequestOptions,
): Promise<void> {
  await daemonSend(target, "POST", `${serverPath(uuid)}/install`, { reinstall }, null, options);
}

export async function powerDaemonServer(
  target: DaemonTarget,
  uuid: string,
  action: PowerAction,
  options?: DaemonRequestOptions,
): Promise<void> {
  await daemonSend(target, "POST", `${serverPath(uuid)}/power`, { action }, null, options);
}

export async function sendDaemonCommand(
  target: DaemonTarget,
  uuid: string,
  command: string,
  options?: DaemonRequestOptions,
): Promise<void> {
  await daemonSend(target, "POST", `${serverPath(uuid)}/commands`, { command }, null, options);
}

/** Stand des Datei-Umzugs aus Pelican für einen Server. */
export function fetchDaemonImport(
  target: DaemonTarget,
  uuid: string,
  options?: DaemonRequestOptions,
): Promise<DaemonImportStatus> {
  return daemonGet(target, `${serverPath(uuid)}/import`, daemonImportStatusSchema, options);
}

/** Beginnt den Umzug der Dateien aus Pelican (import) oder zurück (revert); er läuft im Hintergrund. */
export async function startDaemonImport(
  target: DaemonTarget,
  uuid: string,
  direction: DaemonImportDirection,
  options?: DaemonRequestOptions,
): Promise<DaemonImportStatus> {
  const status = await daemonSend(
    target,
    "POST",
    `${serverPath(uuid)}/import`,
    { direction },
    daemonImportStatusSchema,
    { timeoutMs: 30_000, ...options },
  );
  if (!status) {
    throw new DaemonError("invalid_response", "Leere Antwort des Daemons.");
  }
  return status;
}

/** Schließt den Import ab; danach ist kein Rückweg zu Pelican mehr möglich. */
export async function forgetDaemonImport(
  target: DaemonTarget,
  uuid: string,
  options?: DaemonRequestOptions,
): Promise<void> {
  await daemonSend(target, "DELETE", `${serverPath(uuid)}/import`, undefined, null, options);
}

// ───────────────────────────── Transfers ─────────────────────────────

/** Bereitet die Ziel-Node vor: Der Server wird dort leer und gesperrt angelegt. */
export async function prepareDaemonTransfer(
  target: DaemonTarget,
  config: DaemonServerConfig,
  options?: DaemonRequestOptions,
): Promise<void> {
  await daemonSend(target, "POST", "/api/transfers", config, null, options);
}

/** Empfangs-Endpunkt der Ziel-Node, an den die Quelle die Dateien schickt. */
export function daemonTransferArchiveUrl(
  target: Pick<DaemonTarget, "scheme" | "fqdn" | "daemonPort">,
  uuid: string,
): string {
  return `${daemonBaseUrl(target)}/api/transfers/${encodeURIComponent(uuid)}/archive`;
}

/** Startet auf der Quelle das Senden an die Ziel-Node (läuft im Hintergrund). */
export async function sendDaemonTransfer(
  target: DaemonTarget,
  uuid: string,
  request: DaemonTransferSend,
  options?: DaemonRequestOptions,
): Promise<void> {
  await daemonSend(target, "POST", `${serverPath(uuid)}/transfer`, request, null, options);
}

/** Stand des Transfers auf einer Node (Quelle oder Ziel). */
export function fetchDaemonTransfer(
  target: DaemonTarget,
  uuid: string,
  options?: DaemonRequestOptions,
): Promise<DaemonTransferStatus> {
  return daemonGet(target, `${serverPath(uuid)}/transfer`, daemonTransferStatusSchema, options);
}

/** Bricht das Senden ab bzw. gibt den Server auf der Quelle wieder frei. */
export async function abortDaemonTransfer(
  target: DaemonTarget,
  uuid: string,
  options?: DaemonRequestOptions,
): Promise<void> {
  await daemonSend(target, "DELETE", `${serverPath(uuid)}/transfer`, undefined, null, {
    timeoutMs: 60_000,
    ...options,
  });
}

export function fetchDaemonServers(
  target: DaemonTarget,
  options?: DaemonRequestOptions,
): Promise<{ servers: DaemonServerState[] }> {
  return daemonGet(target, "/api/servers", daemonServerListSchema, options);
}

export function fetchDaemonServer(
  target: DaemonTarget,
  uuid: string,
  options?: DaemonRequestOptions,
): Promise<DaemonServerDetail> {
  return daemonGet(target, serverPath(uuid), daemonServerDetailSchema, options);
}

export function fetchDaemonInstallLog(
  target: DaemonTarget,
  uuid: string,
  options?: DaemonRequestOptions,
): Promise<DaemonInstallLog> {
  return daemonGet(target, `${serverPath(uuid)}/install-log`, daemonInstallLogSchema, options);
}

/** Minutenwerte aller Server der Node nach since. */
export function fetchDaemonServerMetrics(
  target: DaemonTarget,
  since: Date,
  options?: DaemonRequestOptions,
): Promise<DaemonServerMetrics> {
  return daemonGet(
    target,
    `/api/metrics/servers?since=${encodeURIComponent(since.toISOString())}`,
    daemonServerMetricsSchema,
    options,
  );
}

/**
 * Sperrt alle bisher ausgestellten Konsolen-Tokens für den Server: für die genannten Nutzer oder, mit leerer
 * Liste, für alle. Offene Verbindungen dieser Nutzer trennt der Daemon sofort.
 */
export async function revokeDaemonTokens(
  target: DaemonTarget,
  uuid: string,
  users: readonly string[],
  options?: DaemonRequestOptions,
): Promise<void> {
  await daemonSend(target, "POST", `${serverPath(uuid)}/ws/revoke`, { users: [...users] }, null, options);
}

/** Konsolen-Logs eines Servers, neueste zuerst. */
export function fetchDaemonLogs(
  target: DaemonTarget,
  uuid: string,
  options?: DaemonRequestOptions,
): Promise<DaemonLogList> {
  return daemonGet(target, `${serverPath(uuid)}/logs`, daemonLogListSchema, options);
}

export interface DaemonLogQuery {
  /** Suchtext (ohne Beachtung der Groß-/Kleinschreibung) */
  text?: string;
  /** Nur Zeilen des Daemons und der Installation */
  systemOnly?: boolean;
  limit?: number;
}

function logPath(uuid: string, date: string): string {
  if (!LOG_DATE_PATTERN.test(date)) {
    throw new DaemonError("http", "Ungültiges Datum.", 400, "log_not_found");
  }
  return `${serverPath(uuid)}/logs/${date}`;
}

/** Die letzten passenden Zeilen eines Tages. */
export async function fetchDaemonLog(
  target: DaemonTarget,
  uuid: string,
  date: string,
  query: DaemonLogQuery = {},
  options?: DaemonRequestOptions,
): Promise<DaemonLogPage> {
  const params = new URLSearchParams();
  if (query.text) {
    params.set("q", query.text);
  }
  if (query.systemOnly) {
    params.set("system", "1");
  }
  if (query.limit !== undefined) {
    params.set("limit", String(query.limit));
  }
  const suffix = params.size > 0 ? `?${params.toString()}` : "";
  return daemonGet(target, `${logPath(uuid, date)}${suffix}`, daemonLogPageSchema, {
    timeoutMs: 30_000,
    ...options,
  });
}

/** Lädt ein Tages-Log als Datenstrom (text/plain), z. B. zum Durchreichen als Download. */
export async function downloadDaemonLog(
  target: DaemonTarget,
  uuid: string,
  date: string,
  options?: DaemonRequestOptions,
): Promise<Response> {
  return send(target, "GET", `${logPath(uuid, date)}/download`, undefined, { timeoutMs: 30_000, ...options });
}

// ───────────────────────────── Dateien ─────────────────────────────

function filesPath(uuid: string, action: string, path?: string): string {
  const query = path === undefined ? "" : `?${new URLSearchParams({ path }).toString()}`;
  return `${serverPath(uuid)}/files/${action}${query}`;
}

/** Inhalt eines Ordners. */
export function listDaemonFiles(
  target: DaemonTarget,
  uuid: string,
  path: string,
  options?: DaemonRequestOptions,
): Promise<DaemonFileList> {
  return daemonGet(target, filesPath(uuid, "list", path), daemonFileListSchema, {
    timeoutMs: 15_000,
    ...options,
  });
}

export interface DaemonFileContent {
  content: string;
  /** Oktal, z. B. "644" */
  permissions: string;
  modifiedAt: string;
}

/** Liest eine Textdatei für den Editor (höchstens EDITOR_MAX_BYTES). */
export async function readDaemonFile(
  target: DaemonTarget,
  uuid: string,
  path: string,
  options?: DaemonRequestOptions,
): Promise<DaemonFileContent> {
  const response = await send(target, "GET", filesPath(uuid, "contents", path), undefined, {
    timeoutMs: 15_000,
    ...options,
  });
  const content = await response.text();
  if (Buffer.byteLength(content, "utf8") > EDITOR_MAX_BYTES) {
    throw new DaemonError("invalid_response", "Die Datei ist größer als erwartet.", response.status);
  }
  return {
    content,
    permissions: response.headers.get("X-File-Permissions") ?? "644",
    modifiedAt: response.headers.get("X-File-Modified") ?? new Date(0).toISOString(),
  };
}

/** Speichert den Inhalt einer Datei (legt sie bei Bedarf an). */
export async function writeDaemonFile(
  target: DaemonTarget,
  uuid: string,
  path: string,
  content: string,
  options?: DaemonRequestOptions,
): Promise<DaemonFileEntry> {
  const entry = await daemonSend(
    target,
    "POST",
    filesPath(uuid, "write", path),
    new RawBody(content, "text/plain; charset=utf-8"),
    daemonFileEntrySchema,
    { timeoutMs: 30_000, ...options },
  );
  return entry as DaemonFileEntry;
}

export async function createDaemonFolder(
  target: DaemonTarget,
  uuid: string,
  path: string,
  options?: DaemonRequestOptions,
): Promise<DaemonFileEntry> {
  return (await daemonSend(
    target,
    "POST",
    filesPath(uuid, "create-folder"),
    { path },
    daemonFileEntrySchema,
    options,
  )) as DaemonFileEntry;
}

export async function renameDaemonFiles(
  target: DaemonTarget,
  uuid: string,
  items: readonly { from: string; to: string }[],
  options?: DaemonRequestOptions,
): Promise<DaemonFileBatch> {
  return (await daemonSend(target, "POST", filesPath(uuid, "rename"), { items }, daemonFileBatchSchema, {
    timeoutMs: 60_000,
    ...options,
  })) as DaemonFileBatch;
}

export async function copyDaemonFile(
  target: DaemonTarget,
  uuid: string,
  from: string,
  to: string,
  options?: DaemonRequestOptions,
): Promise<DaemonFileEntry> {
  return (await daemonSend(target, "POST", filesPath(uuid, "copy"), { from, to }, daemonFileEntrySchema, {
    timeoutMs: 120_000,
    ...options,
  })) as DaemonFileEntry;
}

export async function deleteDaemonFiles(
  target: DaemonTarget,
  uuid: string,
  paths: readonly string[],
  options?: DaemonRequestOptions,
): Promise<DaemonFileBatch> {
  return (await daemonSend(target, "POST", filesPath(uuid, "delete"), { paths }, daemonFileBatchSchema, {
    timeoutMs: 120_000,
    ...options,
  })) as DaemonFileBatch;
}

export async function chmodDaemonFiles(
  target: DaemonTarget,
  uuid: string,
  items: readonly { path: string; mode: string }[],
  options?: DaemonRequestOptions,
): Promise<DaemonFileBatch> {
  return (await daemonSend(
    target,
    "POST",
    filesPath(uuid, "chmod"),
    { items },
    daemonFileBatchSchema,
    options,
  )) as DaemonFileBatch;
}

/** Startet das Packen im Hintergrund; den Fortschritt liefert listDaemonFileJobs. */
export async function compressDaemonFiles(
  target: DaemonTarget,
  uuid: string,
  root: string,
  files: readonly string[],
  format: ArchiveFormat,
  options?: DaemonRequestOptions,
): Promise<DaemonFileJob> {
  return (await daemonSend(
    target,
    "POST",
    filesPath(uuid, "compress"),
    { root, files, format },
    daemonFileJobSchema,
    options,
  )) as DaemonFileJob;
}

export async function decompressDaemonFile(
  target: DaemonTarget,
  uuid: string,
  path: string,
  destination: string,
  options?: DaemonRequestOptions,
): Promise<DaemonFileJob> {
  return (await daemonSend(
    target,
    "POST",
    filesPath(uuid, "decompress"),
    { path, destination },
    daemonFileJobSchema,
    options,
  )) as DaemonFileJob;
}

/** Lädt eine Datei aus dem Internet in einen Ordner (der Daemon sperrt private Netze). */
export async function pullDaemonFile(
  target: DaemonTarget,
  uuid: string,
  url: string,
  directory: string,
  name: string,
  options?: DaemonRequestOptions,
): Promise<DaemonFileJob> {
  return (await daemonSend(
    target,
    "POST",
    filesPath(uuid, "pull"),
    { url, directory, name },
    daemonFileJobSchema,
    options,
  )) as DaemonFileJob;
}

/**
 * Holt einen Ordner per SFTP von einem anderen Server. allowPrivate erlaubt Ziele im lokalen Netz (nur für
 * Admins setzen: sonst erreichen Nutzer über die Node Dienste im internen Netz).
 */
export async function sftpImportDaemonFiles(
  target: DaemonTarget,
  uuid: string,
  request: FileSftpImportRequest & { allowPrivate: boolean },
  options?: DaemonRequestOptions,
): Promise<DaemonFileJob> {
  return (await daemonSend(
    target,
    "POST",
    filesPath(uuid, "sftp-import"),
    request,
    daemonFileJobSchema,
    options,
  )) as DaemonFileJob;
}

export async function listDaemonFileJobs(
  target: DaemonTarget,
  uuid: string,
  options?: DaemonRequestOptions,
): Promise<DaemonFileJob[]> {
  return (await daemonGet(target, filesPath(uuid, "jobs"), daemonFileJobListSchema, options)).jobs;
}

export async function cancelDaemonFileJob(
  target: DaemonTarget,
  uuid: string,
  id: string,
  options?: DaemonRequestOptions,
): Promise<void> {
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) {
    throw new DaemonError("http", "Der Auftrag existiert nicht.", 404, "job_not_found");
  }
  await daemonSend(target, "DELETE", `${serverPath(uuid)}/files/jobs/${id}`, undefined, null, options);
}

const backupUuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function backupPath(uuid: string, backup: string, suffix = ""): string {
  if (!backupUuidPattern.test(backup)) {
    throw new DaemonError("http", "Ungültige Backup-UUID.", 400, "invalid_backup");
  }
  return `${serverPath(uuid)}/backups/${backup}${suffix}`;
}

/** Laufender Backup-Auftrag des Servers (höchstens einer). */
export async function listDaemonBackupJobs(
  target: DaemonTarget,
  uuid: string,
  options?: DaemonRequestOptions,
): Promise<DaemonBackupJob[]> {
  return (await daemonGet(target, `${serverPath(uuid)}/backups`, daemonBackupJobListSchema, options)).jobs;
}

/** Startet ein Backup; Ziel und Ausnahmen holt der Daemon beim Panel, das Ergebnis meldet er dorthin. */
export async function createDaemonBackup(
  target: DaemonTarget,
  uuid: string,
  backup: string,
  options?: DaemonRequestOptions,
): Promise<void> {
  if (!backupUuidPattern.test(backup)) {
    throw new DaemonError("http", "Ungültige Backup-UUID.", 400, "invalid_backup");
  }
  await daemonSend(target, "POST", `${serverPath(uuid)}/backups`, { backup }, null, options);
}

/** Spielt ein Backup zurück; truncate löscht vorher alle Dateien des Servers. */
export async function restoreDaemonBackup(
  target: DaemonTarget,
  uuid: string,
  backup: string,
  truncate: boolean,
  options?: DaemonRequestOptions,
): Promise<void> {
  await daemonSend(target, "POST", backupPath(uuid, backup, "/restore"), { truncate }, null, options);
}

/** Löscht ein Backup beim Ziel; ein laufendes Anlegen wird abgebrochen. */
export async function deleteDaemonBackup(
  target: DaemonTarget,
  uuid: string,
  backup: string,
  options?: DaemonRequestOptions,
): Promise<void> {
  await daemonSend(target, "DELETE", backupPath(uuid, backup), undefined, null, {
    timeoutMs: 60_000,
    ...options,
  });
}

/** Pfad des Downloads im Daemon; der Browser hängt ?token= an. */
export function daemonBackupDownloadPath(uuid: string, backup: string): string {
  return backupPath(uuid, backup, "/download");
}
