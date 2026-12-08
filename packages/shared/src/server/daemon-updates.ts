import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { z } from "zod";
import { DAEMON_API_VERSION } from "../daemon/protocol";
import { daemonManifestSchema, type DaemonManifest } from "../daemon/updates";
import {
  DAEMON_UPDATE_RETRY_MS,
  updaterInfoSchema,
  updaterStateSchema,
  updaterStatusSchema,
  type UpdaterInfo,
  type UpdaterState,
  type UpdaterStatus,
} from "../updates";
import { DaemonError, fetchDaemonUpdate, startDaemonUpdate, type DaemonTarget } from "./daemon-client";

/** Erste API-Version des Daemons, die sich per Panel aktualisieren lässt */
export const DAEMON_UPDATE_API_VERSION = 4;

async function readJson<T extends z.ZodType>(path: string, schema: T): Promise<z.output<T> | null> {
  try {
    const result = schema.safeParse(JSON.parse(await readFile(path, "utf8")));
    return result.success ? result.data : null;
  } catch {
    return null;
  }
}

/** Manifest der Daemon-Version, die deploy/update.sh für die Nodes bereitgestellt hat. */
export function readDaemonManifest(updateDir: string): Promise<DaemonManifest | null> {
  return readJson(join(updateDir, "daemon", "manifest.json"), daemonManifestSchema);
}

export interface UpdaterFiles {
  /** null: `deploy/update.sh install` wurde noch nicht ausgeführt */
  info: UpdaterInfo | null;
  state: UpdaterState | null;
  status: UpdaterStatus | null;
}

export async function readUpdaterFiles(updateDir: string): Promise<UpdaterFiles> {
  const [info, state, status] = await Promise.all([
    readJson(join(updateDir, "updater.json"), updaterInfoSchema),
    readJson(join(updateDir, "state.json"), updaterStateSchema),
    readJson(join(updateDir, "status.json"), updaterStatusSchema),
  ]);
  return { info, state, status };
}

export interface NodeUpdateFields {
  daemonVersion: string | null;
  daemonApiVersion: number | null;
  daemonUpdateVersion: string | null;
  daemonUpdateRequestedAt: Date | null;
  daemonUpdateError: string | null;
}

export type NodeDaemonUpdateState =
  /** Noch keine Version gemeldet */
  | "unknown"
  | "current"
  /** Daemon zu alt für Updates per Panel: einmal von Hand aktualisieren */
  | "unsupported"
  | "updating"
  | "failed"
  | "outdated";

export function nodeDaemonUpdateState(
  node: NodeUpdateFields,
  manifest: DaemonManifest,
  now: Date,
): NodeDaemonUpdateState {
  if (!node.daemonVersion) {
    return "unknown";
  }
  if (node.daemonVersion === manifest.version) {
    return "current";
  }
  if ((node.daemonApiVersion ?? 1) < Math.min(DAEMON_UPDATE_API_VERSION, DAEMON_API_VERSION)) {
    return "unsupported";
  }
  if (node.daemonUpdateVersion === manifest.version) {
    if (node.daemonUpdateError) {
      return "failed";
    }
    if (
      node.daemonUpdateRequestedAt &&
      now.getTime() - node.daemonUpdateRequestedAt.getTime() < DAEMON_UPDATE_RETRY_MS
    ) {
      return "updating";
    }
  }
  return "outdated";
}

/** Ein automatischer neuer Versuch nach einem Fehler erst nach DAEMON_UPDATE_RETRY_MS. */
export function daemonUpdateRetryDue(node: NodeUpdateFields, now: Date): boolean {
  return (
    !node.daemonUpdateRequestedAt ||
    now.getTime() - node.daemonUpdateRequestedAt.getTime() >= DAEMON_UPDATE_RETRY_MS
  );
}

export interface DaemonUpdateOutcome {
  /** Gespeichert wird: Zielversion, Zeitpunkt und Fehler (null = angenommen) */
  version: string;
  error: string | null;
}

function errorText(error: unknown): string {
  if (error instanceof DaemonError) {
    return error.message.slice(0, 2000);
  }
  return (error instanceof Error ? error.message : String(error)).slice(0, 2000);
}

/** Stößt das Update auf der Node an. Fehler kommen als Text zurück, nicht als Ausnahme. */
export async function requestNodeDaemonUpdate(
  target: DaemonTarget,
  manifest: DaemonManifest,
): Promise<DaemonUpdateOutcome> {
  try {
    await startDaemonUpdate(target, manifest, { timeoutMs: 30_000 });
    return { version: manifest.version, error: null };
  } catch (error) {
    return { version: manifest.version, error: errorText(error) };
  }
}

/**
 * Fragt den Stand eines laufenden Updates ab. Liefert den Fehler, wenn die Node das Update für die
 * Zielversion als gescheitert meldet, sonst null (läuft noch oder Node nicht erreichbar).
 */
export async function pollNodeDaemonUpdate(target: DaemonTarget, version: string): Promise<string | null> {
  try {
    const info = await fetchDaemonUpdate(target, { timeoutMs: 15_000 });
    if (info.status.version === version && info.status.state === "failed") {
      return info.status.message || "Update fehlgeschlagen";
    }
    return null;
  } catch {
    return null;
  }
}
