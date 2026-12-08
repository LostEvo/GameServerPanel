import type { DatabaseClient } from "@gsp/db";
import { DAEMON_METRIC_BUFFER_HOURS } from "@gsp/shared";
import {
  DaemonError,
  decryptSecret,
  fetchDaemonMetrics,
  fetchDaemonServerMetrics,
  fetchDaemonSystem,
  type DaemonRequestOptions,
  type DaemonTarget,
} from "@gsp/shared/server";

export interface NodePollResult {
  nodeId: string;
  ok: boolean;
  samples: number;
  serverSamples: number;
  error?: string;
  /** Minutenwerte der Server ließen sich nicht abfragen (die Node selbst ist erreichbar) */
  serverMetricsError?: string;
}

export interface TelemetryResult {
  nodes: number;
  reachable: number;
  samples: number;
  serverSamples: number;
  results: NodePollResult[];
}

/**
 * Fragt jede Node ab: Systeminfos (Lebenszeichen, Daemon-Version) und neue Minutenwerte seit dem letzten
 * gespeicherten Wert. Ein nicht erreichbarer Daemon hält die anderen nicht auf.
 */
export async function pollNodeTelemetry(
  db: DatabaseClient,
  appKey: Buffer,
  now: Date = new Date(),
  options: DaemonRequestOptions = {},
): Promise<TelemetryResult> {
  const nodes = await db.node.findMany({
    select: { id: true, scheme: true, fqdn: true, daemonPort: true, tokenId: true, token: true },
  });
  const results = await Promise.all(
    nodes.map(async (node): Promise<NodePollResult> => {
      try {
        const target = {
          scheme: node.scheme,
          fqdn: node.fqdn,
          daemonPort: node.daemonPort,
          tokenId: node.tokenId,
          token: decryptSecret(node.token, appKey),
        };
        const system = await fetchDaemonSystem(target, options);
        await db.node.update({
          where: { id: node.id },
          data: { lastSeenAt: now, daemonVersion: system.version, daemonApiVersion: system.apiVersion },
        });

        const latest = await db.nodeMetric.findFirst({
          where: { nodeId: node.id, resolution: "MINUTE" },
          orderBy: { ts: "desc" },
          select: { ts: true },
        });
        const bufferStart = new Date(now.getTime() - DAEMON_METRIC_BUFFER_HOURS * 3600 * 1000);
        const since = latest && latest.ts > bufferStart ? latest.ts : bufferStart;
        const metrics = await fetchDaemonMetrics(target, since, options);
        const fresh = metrics.samples.filter((sample) => new Date(sample.ts) > since);
        if (fresh.length > 0) {
          await db.nodeMetric.createMany({
            data: fresh.map((sample) => ({
              nodeId: node.id,
              ts: new Date(sample.ts),
              resolution: "MINUTE" as const,
              cpu: sample.cpu,
              memUsed: BigInt(sample.memUsed),
              memTotal: BigInt(sample.memTotal),
              diskUsed: BigInt(sample.diskUsed),
              diskTotal: BigInt(sample.diskTotal),
              netRx: BigInt(sample.netRx),
              netTx: BigInt(sample.netTx),
            })),
            skipDuplicates: true,
          });
        }
        try {
          const serverSamples = await pollServerMetrics(db, node.id, target, now, options);
          return { nodeId: node.id, ok: true, samples: fresh.length, serverSamples };
        } catch (error) {
          return {
            nodeId: node.id,
            ok: true,
            samples: fresh.length,
            serverSamples: 0,
            serverMetricsError: describe(error),
          };
        }
      } catch (error) {
        return { nodeId: node.id, ok: false, samples: 0, serverSamples: 0, error: describe(error) };
      }
    }),
  );
  return {
    nodes: nodes.length,
    reachable: results.filter((result) => result.ok).length,
    samples: results.reduce((sum, result) => sum + result.samples, 0),
    serverSamples: results.reduce((sum, result) => sum + result.serverSamples, 0),
    results,
  };
}

function describe(error: unknown): string {
  return error instanceof DaemonError ? `${error.kind}: ${error.message}` : String(error);
}

/**
 * Holt die Minutenwerte aller Server der Node seit dem neuesten gespeicherten Wert. Der Daemon schließt die
 * Minute für alle Server gleichzeitig ab; der neueste Wert der Node ist daher eine sichere Untergrenze.
 * Doppelte Werte verhindert der eindeutige Index (serverId, resolution, ts).
 */
async function pollServerMetrics(
  db: DatabaseClient,
  nodeId: string,
  target: DaemonTarget,
  now: Date,
  options: DaemonRequestOptions,
): Promise<number> {
  const servers = await db.server.findMany({ where: { nodeId }, select: { id: true, uuid: true } });
  if (servers.length === 0) {
    return 0;
  }
  const latest = await db.serverMetric.findFirst({
    where: { resolution: "MINUTE", server: { nodeId } },
    orderBy: { ts: "desc" },
    select: { ts: true },
  });
  const bufferStart = new Date(now.getTime() - DAEMON_METRIC_BUFFER_HOURS * 3600 * 1000);
  const since = latest && latest.ts > bufferStart ? latest.ts : bufferStart;
  const metrics = await fetchDaemonServerMetrics(target, since, options);
  const idByUuid = new Map(servers.map((server) => [server.uuid, server.id]));
  const rows = Object.entries(metrics.servers).flatMap(([uuid, samples]) => {
    const serverId = idByUuid.get(uuid);
    if (!serverId) {
      return [];
    }
    return samples
      .filter((sample) => new Date(sample.ts) > since)
      .map((sample) => ({
        serverId,
        ts: new Date(sample.ts),
        resolution: "MINUTE" as const,
        cpu: sample.cpu,
        memUsed: BigInt(sample.memUsed),
        diskUsed: BigInt(sample.diskUsed),
        netRx: BigInt(sample.netRx),
        netTx: BigInt(sample.netTx),
      }));
  });
  if (rows.length === 0) {
    return 0;
  }
  const result = await db.serverMetric.createMany({ data: rows, skipDuplicates: true });
  return result.count;
}
