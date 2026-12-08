import "server-only";
import {
  DAEMON_TOKEN_PERMISSIONS,
  type DaemonLogList,
  type DaemonLogPage,
  type MetricSlot,
  type RemoteActivity,
} from "@gsp/shared";
import {
  daemonBaseUrl,
  deriveDaemonSigningKey,
  downloadDaemonLog,
  fetchDaemonLog,
  fetchDaemonLogs,
  revokeDaemonTokens,
  signDaemonToken,
  type DaemonLogQuery,
} from "@gsp/shared/server";
import { canServer, type ServerAccess } from "../auth/server-access";
import { db } from "../db";
import { env } from "../env";
import {
  buildMetricSeries,
  daemonTarget,
  metricRangeResolutions,
  metricRangeStart,
  type MetricRange,
} from "./nodes";
import { toDaemonFailure, type DaemonFailure } from "./servers";

/** Signaturschlüssel für Konsolen-Tokens, abgeleitet aus dem APP_KEY. */
export function daemonSigningKey() {
  return deriveDaemonSigningKey(env().APP_KEY);
}

/** Öffentliche Schlüssel für GET /api/remote/keys. */
export function daemonPublicKeys(): { keys: { kid: string; publicKey: string }[] } {
  const key = daemonSigningKey();
  return { keys: [{ kid: key.kid, publicKey: key.publicKeyBase64 }] };
}

export interface ConsoleTicket {
  token: string;
  /** WebSocket-Adresse des Daemons */
  url: string;
  expiresAt: string;
  permissions: string[];
}

export type ConsoleTicketResult =
  | { status: "ok"; ticket: ConsoleTicket }
  | { status: "error"; error: "not_found" | "suspended" | "importing" };

/**
 * Stellt ein kurzlebiges Token für die Konsole aus. Es gilt nur für diesen Server auf seiner Node und enthält
 * nur die Konsolenrechte, die der Nutzer gerade hat.
 */
export async function issueConsoleTicket(access: ServerAccess): Promise<ConsoleTicketResult> {
  const server = await db().server.findUnique({
    where: { id: access.server.id },
    select: {
      uuid: true,
      status: true,
      node: { select: { uuid: true, scheme: true, fqdn: true, daemonPort: true } },
    },
  });
  if (!server) {
    return { status: "error", error: "not_found" };
  }
  if (server.status === "suspended") {
    return { status: "error", error: "suspended" };
  }
  // Während der Übernahme läuft der Server noch unter Pelican oder seine Dateien werden verschoben
  if (server.status === "importing") {
    return { status: "error", error: "importing" };
  }
  const permissions = DAEMON_TOKEN_PERMISSIONS.filter((permission) => canServer(access, permission));
  const { token, claims } = signDaemonToken(daemonSigningKey(), {
    issuer: env().APP_URL,
    userId: access.current.user.id,
    nodeUuid: server.node.uuid,
    serverUuid: server.uuid,
    permissions,
    purpose: "console",
  });
  const base = daemonBaseUrl(server.node).replace(/^http/, "ws");
  return {
    status: "ok",
    ticket: {
      token,
      url: `${base}/api/servers/${server.uuid}/ws`,
      expiresAt: new Date(claims.exp * 1000).toISOString(),
      permissions,
    },
  };
}

/**
 * Sperrt Konsolen-Tokens auf der Node (leere Liste: alle Nutzer) und trennt offene Verbindungen. Schlägt das
 * fehl, laufen bestehende Tokens spätestens nach ihrer Laufzeit (10 Minuten) ab; der Fehler wird nur protokolliert.
 */
export async function revokeConsoleAccess(serverId: string, users: readonly string[]): Promise<boolean> {
  const server = await db().server.findUnique({ where: { id: serverId }, include: { node: true } });
  if (!server) {
    return false;
  }
  try {
    await revokeDaemonTokens(daemonTarget(server.node), server.uuid, users, { timeoutMs: 4000 });
    return true;
  } catch (error) {
    console.error("Konsolen-Tokens konnten nicht gesperrt werden", server.uuid, toDaemonFailure(error));
    return false;
  }
}

/** Abweichung, die für gemeldete Zeitpunkte toleriert wird; spätere werden auf "jetzt" gesetzt. */
const ACTIVITY_CLOCK_SKEW_MS = 5 * 60 * 1000;

/**
 * Übernimmt Aktivitäten, die ein Daemon meldet. Nur Server dieser Node und existierende Nutzer werden
 * angenommen; alles andere wird stillschweigend verworfen, damit ein fehlerhafter Eintrag nicht den ganzen
 * Stapel blockiert. Liefert die Zahl der gespeicherten Einträge.
 */
export async function recordRemoteActivity(
  nodeId: string,
  events: RemoteActivity["events"],
  now: Date = new Date(),
): Promise<number> {
  const uuids = [...new Set(events.map((entry) => entry.server))];
  const userIds = [...new Set(events.map((entry) => entry.user))];
  const [servers, users] = await Promise.all([
    db().server.findMany({ where: { nodeId, uuid: { in: uuids } }, select: { id: true, uuid: true } }),
    db().user.findMany({ where: { id: { in: userIds } }, select: { id: true } }),
  ]);
  const serverIds = new Map(servers.map((server) => [server.uuid, server.id]));
  const knownUsers = new Set(users.map((user) => user.id));
  // Backup-Downloads meldet der Daemon mit der UUID; angezeigt wird der Name des Backups.
  const backupUuids = events.flatMap((entry) =>
    entry.event === "server:backup.download" && entry.properties.backup ? [entry.properties.backup] : [],
  );
  const backupNames = new Map(
    backupUuids.length === 0
      ? []
      : (
          await db().backup.findMany({
            where: { uuid: { in: backupUuids }, server: { nodeId } },
            select: { uuid: true, name: true },
          })
        ).map((backup) => [backup.uuid, backup.name]),
  );
  const latest = now.getTime() + ACTIVITY_CLOCK_SKEW_MS;
  const rows = events.flatMap((entry) => {
    const serverId = serverIds.get(entry.server);
    if (!serverId || !knownUsers.has(entry.user)) {
      return [];
    }
    const at = new Date(entry.at);
    return [
      {
        event: entry.event,
        actorId: entry.user,
        serverId,
        nodeId,
        ip: entry.ip === "" ? null : entry.ip,
        properties:
          entry.event === "server:backup.download"
            ? { ...entry.properties, name: backupNames.get(entry.properties.backup ?? "") ?? "" }
            : entry.properties,
        createdAt: at.getTime() > latest ? now : at,
      },
    ];
  });
  if (rows.length === 0) {
    return 0;
  }
  const result = await db().activityLog.createMany({ data: rows });
  return result.count;
}

export type LogsResult<T> = { ok: true; data: T } | { ok: false; failure: DaemonFailure };

async function serverTarget(serverId: string) {
  const server = await db().server.findUnique({ where: { id: serverId }, include: { node: true } });
  return server ? { uuid: server.uuid, target: daemonTarget(server.node) } : null;
}

/** Tage, für die es Konsolen-Logs gibt (neueste zuerst). */
export async function listConsoleLogs(serverId: string): Promise<LogsResult<DaemonLogList> | null> {
  const server = await serverTarget(serverId);
  if (!server) {
    return null;
  }
  try {
    return { ok: true, data: await fetchDaemonLogs(server.target, server.uuid, { timeoutMs: 8000 }) };
  } catch (error) {
    return { ok: false, failure: toDaemonFailure(error) };
  }
}

/** Die letzten passenden Zeilen eines Tages. */
export async function readConsoleLog(
  serverId: string,
  date: string,
  query: DaemonLogQuery,
): Promise<LogsResult<DaemonLogPage> | null> {
  const server = await serverTarget(serverId);
  if (!server) {
    return null;
  }
  try {
    return { ok: true, data: await fetchDaemonLog(server.target, server.uuid, date, query) };
  } catch (error) {
    return { ok: false, failure: toDaemonFailure(error) };
  }
}

/** Das Log eines Tages als Datenstrom zum Herunterladen. */
export async function openConsoleLog(
  serverId: string,
  date: string,
): Promise<{ ok: true; response: Response } | { ok: false; failure: DaemonFailure } | null> {
  const server = await serverTarget(serverId);
  if (!server) {
    return null;
  }
  try {
    return { ok: true, response: await downloadDaemonLog(server.target, server.uuid, date) };
  } catch (error) {
    return { ok: false, failure: toDaemonFailure(error) };
  }
}

/** Zeitreihe eines Servers für die Verlaufsgraphen. cpu ist Prozent eines Kerns. */
export async function loadServerSeries(
  serverId: string,
  range: MetricRange,
  now: number,
): Promise<MetricSlot[]> {
  const rows = await db().serverMetric.findMany({
    where: {
      serverId,
      ts: { gte: metricRangeStart(range, now) },
      resolution: { in: metricRangeResolutions(range) },
    },
    orderBy: { ts: "asc" },
  });
  return buildMetricSeries(
    rows.map((row) => ({
      ts: row.ts,
      resolution: row.resolution,
      cpu: row.cpu,
      memUsed: Number(row.memUsed),
      memTotal: 0,
      diskUsed: Number(row.diskUsed),
      diskTotal: 0,
      netRx: Number(row.netRx),
      netTx: Number(row.netTx),
    })),
    range,
    now,
  );
}
