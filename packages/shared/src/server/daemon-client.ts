import type { z } from "zod";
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

  constructor(kind: DaemonErrorKind, message: string, status: number | null = null) {
    super(message);
    this.name = "DaemonError";
    this.kind = kind;
    this.status = status;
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

/** GET-Anfrage an den Daemon; die Antwort wird gegen das Schema geprüft. */
export async function daemonGet<T extends z.ZodType>(
  target: DaemonTarget,
  path: string,
  schema: T,
  options: DaemonRequestOptions = {},
): Promise<z.output<T>> {
  const fetchImpl = options.fetchImpl ?? fetch;
  let response: Response;
  try {
    response = await fetchImpl(`${daemonBaseUrl(target)}${path}`, {
      method: "GET",
      headers: { Authorization: `Bearer ${target.tokenId}.${target.token}`, Accept: "application/json" },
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
    throw new DaemonError("http", `Der Daemon antwortete mit HTTP ${response.status}.`, response.status);
  }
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
