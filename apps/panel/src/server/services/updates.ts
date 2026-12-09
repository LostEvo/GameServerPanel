import "server-only";
import { randomUUID } from "node:crypto";
import { readdir, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  UPDATER_STALE_MS,
  daemonManifestFiles,
  type DaemonManifest,
  type UpdateRequestAction,
  type UpdaterInfo,
  type UpdaterState,
  type UpdaterStatus,
} from "@gsp/shared";
import {
  nodeDaemonUpdateState,
  readDaemonManifest,
  readUpdaterFiles,
  requestNodeDaemonUpdate,
  type NodeDaemonUpdateState,
} from "@gsp/shared/server";
import { logActivity } from "../activity";
import type { CurrentSession } from "../auth/session";
import { db } from "../db";
import { env } from "../env";
import { getRequestMeta } from "../request";
import { getSettings, updateSettings } from "../settings";
import { daemonTarget } from "./nodes";

/**
 * Updates von Panel und Nodes. Das Panel selbst kann sich nicht aktualisieren (es läuft in einem
 * Container); es legt Aufträge für deploy/update.sh ab, das als systemd-Dienst auf dem Host läuft.
 * Nodes aktualisiert das Panel direkt über die Daemon-API (Binary aus deploy/update/daemon).
 */

const LOG_LINES = 80;

export interface NodeUpdateRow {
  id: string;
  name: string;
  fqdn: string;
  daemonVersion: string | null;
  state: NodeDaemonUpdateState;
  /** Node meldet sich nicht (offline) oder ist im Wartungsmodus */
  offline: boolean;
  maintenance: boolean;
  error: string | null;
  requestedAt: Date | null;
}

export interface UpdateOverview {
  info: UpdaterInfo | null;
  state: UpdaterState | null;
  status: (UpdaterStatus & { stale: boolean }) | null;
  /** Ein Auftrag wartet auf deploy/update.sh */
  queued: boolean;
  log: string[];
  manifest: DaemonManifest | null;
  nodes: NodeUpdateRow[];
  autoUpdateDaemons: boolean;
}

function updateDir(): string {
  return env().UPDATE_DIR;
}

async function readLog(): Promise<string[]> {
  try {
    const text = await readFile(join(updateDir(), "update.log"), "utf8");
    // Farbcodes des Skripts entfernen
    // eslint-disable-next-line no-control-regex
    const lines = text.replace(/\u001b\[[0-9;]*m/g, "").split("\n");
    return lines.filter((line) => line.trim() !== "").slice(-LOG_LINES);
  } catch {
    return [];
  }
}

async function hasQueuedRequest(): Promise<boolean> {
  try {
    return (await readdir(join(updateDir(), "inbox"))).some((name) => name.endsWith(".json"));
  } catch {
    return false;
  }
}

export async function getUpdateOverview(now = new Date()): Promise<UpdateOverview> {
  const [files, log, queued, manifest, settings, nodes] = await Promise.all([
    readUpdaterFiles(updateDir()),
    readLog(),
    hasQueuedRequest(),
    readDaemonManifest(updateDir()),
    getSettings("updates"),
    db().node.findMany({
      orderBy: { name: "asc" },
      select: {
        id: true,
        name: true,
        fqdn: true,
        maintenance: true,
        offlineSince: true,
        lastSeenAt: true,
        daemonVersion: true,
        daemonApiVersion: true,
        daemonUpdateVersion: true,
        daemonUpdateRequestedAt: true,
        daemonUpdateError: true,
      },
    }),
  ]);
  const status = files.status
    ? {
        ...files.status,
        stale:
          files.status.state === "running" &&
          now.getTime() - new Date(files.status.startedAt).getTime() > UPDATER_STALE_MS,
      }
    : null;
  return {
    info: files.info,
    state: files.state,
    status,
    queued,
    log,
    manifest,
    autoUpdateDaemons: settings.autoUpdateDaemons,
    nodes: nodes.map((node) => ({
      id: node.id,
      name: node.name,
      fqdn: node.fqdn,
      daemonVersion: node.daemonVersion,
      state: manifest ? nodeDaemonUpdateState(node, manifest, now) : "unknown",
      offline: node.offlineSince !== null || node.lastSeenAt === null,
      maintenance: node.maintenance,
      error: node.daemonUpdateError,
      requestedAt: node.daemonUpdateRequestedAt,
    })),
  };
}

export type PanelUpdateError = "not_installed" | "running" | "inbox";

/** Legt einen Auftrag für deploy/update.sh ab (gsp-update.path startet es sofort). */
export async function requestPanelUpdate(
  actor: CurrentSession,
  action: UpdateRequestAction,
): Promise<{ status: "ok" } | { status: "error"; error: PanelUpdateError }> {
  const overview = await readUpdaterFiles(updateDir());
  if (!overview.info) {
    return { status: "error", error: "not_installed" };
  }
  const running =
    overview.status?.state === "running" &&
    Date.now() - new Date(overview.status.startedAt).getTime() <= UPDATER_STALE_MS;
  if (action === "update" && (running || (await hasQueuedRequest()))) {
    return { status: "error", error: "running" };
  }
  const id = randomUUID();
  try {
    await writeFile(
      join(updateDir(), "inbox", `${Date.now()}-${id}.json`),
      `${JSON.stringify({ id, action, at: new Date().toISOString(), by: actor.user.id })}\n`,
      { mode: 0o640 },
    );
  } catch {
    return { status: "error", error: "inbox" };
  }
  if (action === "update") {
    const meta = await getRequestMeta();
    await logActivity({
      event: "admin:update.panel",
      actorId: actor.user.id,
      ip: meta.ip,
      properties: { from: overview.state?.current ?? "", to: overview.state?.latest ?? "" },
    });
  }
  return { status: "ok" };
}

export type NodeUpdateError = "no_manifest" | "not_found" | "current" | "unsupported";

/** Stößt das Update einer Node an; das Ergebnis meldet die Telemetrie (neue Version) bzw. der Worker. */
export async function updateNodeDaemon(
  actor: CurrentSession,
  nodeId: string,
): Promise<{ status: "ok"; error: string | null } | { status: "error"; error: NodeUpdateError }> {
  const manifest = await readDaemonManifest(updateDir());
  if (!manifest) {
    return { status: "error", error: "no_manifest" };
  }
  const node = await db().node.findUnique({ where: { id: nodeId } });
  if (!node) {
    return { status: "error", error: "not_found" };
  }
  const state = nodeDaemonUpdateState(node, manifest, new Date());
  if (state === "current") {
    return { status: "error", error: "current" };
  }
  if (state === "unsupported" || state === "unknown") {
    return { status: "error", error: "unsupported" };
  }
  const outcome = await requestNodeDaemonUpdate(daemonTarget(node), manifest);
  await db().node.update({
    where: { id: node.id },
    data: {
      daemonUpdateVersion: outcome.version,
      daemonUpdateRequestedAt: new Date(),
      daemonUpdateError: outcome.error,
    },
  });
  const meta = await getRequestMeta();
  await logActivity({
    event: "admin:update.node",
    actorId: actor.user.id,
    ip: meta.ip,
    properties: { name: node.name, from: node.daemonVersion ?? "", to: manifest.version },
  });
  return { status: "ok", error: outcome.error };
}

/** Alle Nodes, die ein Update brauchen und erreichbar sind. */
export async function updateAllNodeDaemons(
  actor: CurrentSession,
): Promise<{ started: number; failed: number }> {
  const overview = await getUpdateOverview();
  let started = 0;
  let failed = 0;
  for (const node of overview.nodes) {
    if ((node.state !== "outdated" && node.state !== "failed") || node.offline) {
      continue;
    }
    const result = await updateNodeDaemon(actor, node.id);
    if (result.status === "ok" && result.error === null) {
      started++;
    } else {
      failed++;
    }
  }
  return { started, failed };
}

export async function setAutoUpdateDaemons(actor: CurrentSession, enabled: boolean): Promise<void> {
  await updateSettings("updates", { autoUpdateDaemons: enabled });
  const meta = await getRequestMeta();
  await logActivity({
    event: "admin:update.auto",
    actorId: actor.user.id,
    ip: meta.ip,
    properties: { state: enabled ? "on" : "off" },
  });
}

/**
 * Datei für den Download durch eine Node: nur Namen aus dem aktuellen Manifest, damit über diese Route
 * nichts anderes aus dem Update-Ordner herausgeht.
 */
export async function daemonUpdateFile(name: string): Promise<{ path: string; size: number } | null> {
  const manifest = await readDaemonManifest(updateDir());
  if (!manifest || !daemonManifestFiles(manifest).includes(name)) {
    return null;
  }
  const path = join(updateDir(), "daemon", name);
  try {
    const info = await stat(path);
    return info.isFile() ? { path, size: info.size } : null;
  } catch {
    return null;
  }
}

/** Versionen der Daemon-Binaries, die das Panel gerade für Installation und Updates anbietet (null: keine). */
export async function offeredDaemonVersion(): Promise<string | null> {
  const manifest = await readDaemonManifest(updateDir());
  return manifest?.version ?? null;
}
