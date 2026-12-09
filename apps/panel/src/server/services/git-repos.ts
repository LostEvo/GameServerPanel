import "server-only";
import type { ServerGitRepo } from "@gsp/db";
import {
  DAEMON_API_VERSION,
  GIT_REPOS_MAX,
  GIT_SOURCE_DAEMON_API_VERSION,
  type DaemonGitRepo,
  type GitRepoInput,
  type RemoteGitSync,
} from "@gsp/shared";
import { decryptSecret, encryptSecret } from "@gsp/shared/server";
import { logActivity, type ActivityEvent } from "../activity";
import type { ServerAccess } from "../auth/server-access";
import { db } from "../db";
import { env } from "../env";
import { getRequestMeta } from "../request";
import { syncConfig, type DaemonFailure } from "./servers";

/**
 * GitHub-Repositories pro Server. Das Panel speichert sie (Token verschlüsselt) und schickt sie mit der
 * Server-Konfiguration an den Daemon; der holt vor jedem Start den aktuellen Stand und meldet das Ergebnis.
 */

/** Erste API-Version des Daemons mit GitHub-Abgleich */
const GIT_DAEMON_API_VERSION = 3;

export interface GitRepoRow {
  id: string;
  repository: string;
  branch: string;
  path: string;
  /** Ordner im Repository; leer = das ganze Repository */
  source: string;
  hasToken: boolean;
  clean: boolean;
  lastCommit: string | null;
  lastSyncedAt: Date | null;
  lastError: string | null;
  createdAt: Date;
}

export interface GitRepoOverview {
  repos: GitRepoRow[];
  limit: number;
  /** Der Daemon der Node meldet eine API-Version ohne GitHub-Abgleich */
  daemonOutdated: boolean;
}

export type GitRepoError = "not_found" | "limit" | "daemon_outdated" | "source_unsupported";

export type GitRepoResult =
  { status: "ok"; daemon: DaemonFailure | null } | { status: "error"; error: GitRepoError };

function toRow(row: ServerGitRepo): GitRepoRow {
  return {
    id: row.id,
    repository: row.repository,
    branch: row.branch,
    path: row.path,
    source: row.source,
    hasToken: row.token !== null,
    clean: row.clean,
    lastCommit: row.lastCommit,
    lastSyncedAt: row.lastSyncedAt,
    lastError: row.lastError,
    createdAt: row.createdAt,
  };
}

/** Für die Daemon-Konfiguration; ein nicht mehr lesbares Token (APP_KEY getauscht) wird weggelassen. */
export function daemonGitRepos(rows: readonly ServerGitRepo[]): DaemonGitRepo[] {
  return rows.map((row) => {
    let token = "";
    if (row.token) {
      try {
        token = decryptSecret(row.token, env().APP_KEY);
      } catch {
        token = "";
      }
    }
    return {
      id: row.id,
      repository: row.repository,
      branch: row.branch,
      path: row.path,
      // Nur mitschicken, wenn gesetzt: ältere Daemons lehnen unbekannte Felder ab
      ...(row.source ? { source: row.source } : {}),
      token,
      clean: row.clean,
    };
  });
}

function daemonOutdated(apiVersion: number | null): boolean {
  // Unbekannt (noch keine Telemetrie) blockiert nicht; der Daemon lehnt eine Konfiguration notfalls selbst ab.
  return apiVersion !== null && apiVersion < Math.min(GIT_DAEMON_API_VERSION, DAEMON_API_VERSION);
}

/** Ein Ordner im Repository braucht API-Version 5; ein älterer Daemon würde die Konfiguration ablehnen. */
function sourceUnsupported(source: string, apiVersion: number | null): boolean {
  return source !== "" && apiVersion !== null && apiVersion < GIT_SOURCE_DAEMON_API_VERSION;
}

async function nodeApiVersion(serverId: string): Promise<number | null> {
  const server = await db().server.findUnique({
    where: { id: serverId },
    select: { node: { select: { daemonApiVersion: true } } },
  });
  return server?.node.daemonApiVersion ?? null;
}

async function logGitEvent(
  access: ServerAccess,
  event: ActivityEvent,
  repo: Pick<ServerGitRepo, "id" | "repository" | "path">,
): Promise<void> {
  const meta = await getRequestMeta();
  await logActivity({
    event,
    actorId: access.current.user.id,
    serverId: access.server.id,
    ip: meta.ip,
    properties: { repoId: repo.id, repository: repo.repository, path: `/${repo.path}` },
  });
}

export async function listGitRepos(access: ServerAccess): Promise<GitRepoOverview> {
  const [rows, apiVersion] = await Promise.all([
    db().serverGitRepo.findMany({ where: { serverId: access.server.id }, orderBy: { createdAt: "asc" } }),
    nodeApiVersion(access.server.id),
  ]);
  return { repos: rows.map(toRow), limit: GIT_REPOS_MAX, daemonOutdated: daemonOutdated(apiVersion) };
}

export async function getGitRepo(access: ServerAccess, id: string): Promise<GitRepoRow | null> {
  const row = await db().serverGitRepo.findFirst({ where: { id, serverId: access.server.id } });
  return row ? toRow(row) : null;
}

export async function createGitRepo(access: ServerAccess, input: GitRepoInput): Promise<GitRepoResult> {
  const apiVersion = await nodeApiVersion(access.server.id);
  if (daemonOutdated(apiVersion)) {
    return { status: "error", error: "daemon_outdated" };
  }
  if (sourceUnsupported(input.source, apiVersion)) {
    return { status: "error", error: "source_unsupported" };
  }
  const row = await db().$transaction(async (tx) => {
    const count = await tx.serverGitRepo.count({ where: { serverId: access.server.id } });
    if (count >= GIT_REPOS_MAX) {
      return null;
    }
    return tx.serverGitRepo.create({
      data: {
        serverId: access.server.id,
        repository: input.repository,
        branch: input.branch,
        path: input.path,
        source: input.source,
        token: input.token ? encryptSecret(input.token, env().APP_KEY) : null,
        clean: input.clean,
      },
    });
  });
  if (!row) {
    return { status: "error", error: "limit" };
  }
  await logGitEvent(access, "server:github.created", row);
  return { status: "ok", daemon: await syncConfig(access.server.id) };
}

/**
 * Ändert ein Repository. Leeres Token behält das gespeicherte, removeToken entfernt es. Ein anderes
 * Repository, ein anderer Branch, Ziel- oder Quellordner setzt den gemeldeten Stand zurück.
 */
export async function updateGitRepo(
  access: ServerAccess,
  id: string,
  input: GitRepoInput,
  removeToken: boolean,
): Promise<GitRepoResult> {
  const existing = await db().serverGitRepo.findFirst({ where: { id, serverId: access.server.id } });
  if (!existing) {
    return { status: "error", error: "not_found" };
  }
  if (
    input.source !== existing.source &&
    sourceUnsupported(input.source, await nodeApiVersion(access.server.id))
  ) {
    return { status: "error", error: "source_unsupported" };
  }
  const moved =
    existing.repository !== input.repository ||
    existing.branch !== input.branch ||
    existing.path !== input.path ||
    existing.source !== input.source;
  const token = input.token ? encryptSecret(input.token, env().APP_KEY) : removeToken ? null : existing.token;
  const row = await db().serverGitRepo.update({
    where: { id: existing.id },
    data: {
      repository: input.repository,
      branch: input.branch,
      path: input.path,
      source: input.source,
      token,
      clean: input.clean,
      ...(moved ? { lastCommit: null, lastSyncedAt: null, lastError: null } : {}),
    },
  });
  await logGitEvent(access, "server:github.updated", row);
  return { status: "ok", daemon: await syncConfig(access.server.id) };
}

/** Trennt das Repository; die Dateien im Ordner bleiben erhalten. */
export async function deleteGitRepo(access: ServerAccess, id: string): Promise<GitRepoResult> {
  const existing = await db().serverGitRepo.findFirst({ where: { id, serverId: access.server.id } });
  if (!existing) {
    return { status: "error", error: "not_found" };
  }
  await db().serverGitRepo.delete({ where: { id: existing.id } });
  await logGitEvent(access, "server:github.deleted", existing);
  return { status: "ok", daemon: await syncConfig(access.server.id) };
}

/** Ergebnis des Abgleichs vor einem Start (vom Daemon); false, wenn der Server nicht zur Node gehört. */
export async function recordGitSync(nodeId: string, uuid: string, sync: RemoteGitSync): Promise<boolean> {
  const server = await db().server.findUnique({ where: { uuid }, select: { id: true, nodeId: true } });
  if (!server || server.nodeId !== nodeId) {
    return false;
  }
  const rows = await db().serverGitRepo.findMany({
    where: { serverId: server.id, id: { in: sync.results.map((result) => result.id) } },
  });
  const byId = new Map(rows.map((row) => [row.id, row]));
  for (const result of sync.results) {
    const row = byId.get(result.id);
    // Inzwischen gelöscht oder einem anderen Server zugeordnet
    if (!row) {
      continue;
    }
    const at = new Date(result.at);
    await db().serverGitRepo.update({
      where: { id: row.id },
      data: {
        lastCommit: result.commit || row.lastCommit,
        lastSyncedAt: at,
        lastError: result.error ? result.error.slice(0, 2000) : null,
      },
    });
    if (result.error) {
      // Nur beim ersten Fehlschlag in Folge protokollieren, nicht bei jedem Start erneut
      if (row.lastError !== result.error) {
        await logActivity({
          event: "server:github.failed",
          serverId: server.id,
          properties: { repoId: row.id, repository: row.repository, error: result.error.slice(0, 300) },
        });
      }
    } else if (result.changed) {
      await logActivity({
        event: "server:github.synced",
        serverId: server.id,
        properties: { repoId: row.id, repository: row.repository, commit: result.commit.slice(0, 7) },
      });
    }
  }
  return true;
}
