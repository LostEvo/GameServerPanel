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

export type DaemonErrorKind = "unreachable" | "timeout" | "unauthorized" | "http" | "invalid_response";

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
  if (body !== undefined) {
    headers["Content-Type"] = "application/json";
  }
  let response: Response;
  try {
    response = await fetchImpl(`${daemonBaseUrl(target)}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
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
  if (response.status === 401 || response.status === 403) {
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
    throw new DaemonError("http", message, response.status, code);
  }
  return response;
}

async function parseBody<T extends z.ZodType>(response: Response, schema: T): Promise<z.output<T>> {
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    throw new DaemonError("invalid_response", "Die Antwort des Daemons ist kein JSON.", response.status);
  }
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    throw new DaemonError(
      "invalid_response",
      "Die Antwort des Daemons hat ein unerwartetes Format.",
      response.status,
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
