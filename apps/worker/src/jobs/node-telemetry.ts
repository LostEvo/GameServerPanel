import type { DatabaseClient } from "@gsp/db";
import { DAEMON_METRIC_BUFFER_HOURS } from "@gsp/shared";
import {
  DaemonError,
  decryptSecret,
  fetchDaemonMetrics,
  fetchDaemonSystem,
  type DaemonRequestOptions,
} from "@gsp/shared/server";

export interface NodePollResult {
  nodeId: string;
  ok: boolean;
  samples: number;
  error?: string;
}

export interface TelemetryResult {
  nodes: number;
  reachable: number;
  samples: number;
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
          data: { lastSeenAt: now, daemonVersion: system.version },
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
        return { nodeId: node.id, ok: true, samples: fresh.length };
      } catch (error) {
        const message = error instanceof DaemonError ? `${error.kind}: ${error.message}` : String(error);
        return { nodeId: node.id, ok: false, samples: 0, error: message };
      }
    }),
  );
  return {
    nodes: nodes.length,
    reachable: results.filter((result) => result.ok).length,
    samples: results.reduce((sum, result) => sum + result.samples, 0),
    results,
  };
}
