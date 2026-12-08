import type { DatabaseClient } from "@gsp/db";
import { parseSettings } from "@gsp/shared";
import {
  daemonUpdateRetryDue,
  decryptSecret,
  nodeDaemonUpdateState,
  pollNodeDaemonUpdate,
  readDaemonManifest,
  requestNodeDaemonUpdate,
  type DaemonTarget,
} from "@gsp/shared/server";

export interface DaemonUpdateResult {
  /** Version, die deploy/update.sh bereitstellt; null ohne Manifest */
  version: string | null;
  started: number;
  failed: number;
  completed: number;
  /** Nodes, die sich nicht bearbeiten ließen */
  errors?: { nodeId: string; error: string }[];
}

export interface DaemonUpdateDeps {
  now?: Date;
  request?: typeof requestNodeDaemonUpdate;
  poll?: typeof pollNodeDaemonUpdate;
}

/**
 * Zieht die Nodes auf die Daemon-Version nach, die deploy/update.sh bereitgestellt hat (läuft nach jeder
 * Telemetrie-Runde, also mit frischen Versionen). Automatisch nur, wenn die Einstellung an ist, die Node
 * erreichbar ist und nicht im Wartungsmodus steht; nach einem Fehler erst nach DAEMON_UPDATE_RETRY_MS erneut.
 * Laufende Updates werden abgefragt, damit Fehler der Node im Panel erscheinen.
 */
export async function runDaemonUpdates(
  db: DatabaseClient,
  appKey: Buffer,
  updateDir: string,
  deps: DaemonUpdateDeps = {},
): Promise<DaemonUpdateResult> {
  const now = deps.now ?? new Date();
  const request = deps.request ?? requestNodeDaemonUpdate;
  const poll = deps.poll ?? pollNodeDaemonUpdate;
  const result: DaemonUpdateResult = { version: null, started: 0, failed: 0, completed: 0 };
  const manifest = await readDaemonManifest(updateDir);
  if (!manifest) {
    return result;
  }
  result.version = manifest.version;
  const settings = parseSettings(
    "updates",
    (await db.setting.findUnique({ where: { key: "updates" } }))?.value,
  );
  const nodes = await db.node.findMany({
    select: {
      id: true,
      scheme: true,
      fqdn: true,
      daemonPort: true,
      tokenId: true,
      token: true,
      maintenance: true,
      offlineSince: true,
      lastSeenAt: true,
      daemonVersion: true,
      daemonApiVersion: true,
      daemonUpdateVersion: true,
      daemonUpdateRequestedAt: true,
      daemonUpdateError: true,
    },
  });
  const results = await Promise.allSettled(
    nodes.map(async (node) => {
      const state = nodeDaemonUpdateState(node, manifest, now);
      if (state === "current") {
        if (node.daemonUpdateVersion !== null || node.daemonUpdateError !== null) {
          await db.node.update({
            where: { id: node.id },
            data: { daemonUpdateVersion: null, daemonUpdateRequestedAt: null, daemonUpdateError: null },
          });
          if (node.daemonUpdateVersion === manifest.version) {
            result.completed++;
          }
        }
        return;
      }
      const reachable = node.offlineSince === null && node.lastSeenAt !== null;
      if (!reachable) {
        return;
      }
      const target: DaemonTarget = {
        scheme: node.scheme,
        fqdn: node.fqdn,
        daemonPort: node.daemonPort,
        tokenId: node.tokenId,
        token: decryptSecret(node.token, appKey),
      };
      if (state === "updating") {
        const error = await poll(target, manifest.version);
        if (error) {
          await db.node.update({ where: { id: node.id }, data: { daemonUpdateError: error.slice(0, 2000) } });
          result.failed++;
        }
        return;
      }
      const automatic =
        settings.autoUpdateDaemons &&
        !node.maintenance &&
        (state === "outdated" || (state === "failed" && daemonUpdateRetryDue(node, now)));
      if (!automatic) {
        return;
      }
      const outcome = await request(target, manifest);
      await db.node.update({
        where: { id: node.id },
        data: {
          daemonUpdateVersion: outcome.version,
          daemonUpdateRequestedAt: now,
          daemonUpdateError: outcome.error,
        },
      });
      if (outcome.error) {
        result.failed++;
      } else {
        result.started++;
      }
    }),
  );
  // Eine Node mit Fehler (z. B. nicht lesbarer Token) hält die anderen nicht auf.
  result.errors = results.flatMap((entry, index) =>
    entry.status === "rejected"
      ? [
          {
            nodeId: nodes[index]?.id ?? "",
            error: String(entry.reason instanceof Error ? entry.reason.message : entry.reason),
          },
        ]
      : [],
  );
  return result;
}
