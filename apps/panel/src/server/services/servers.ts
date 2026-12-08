import "server-only";
import { randomUUID } from "node:crypto";
import {
  buildDaemonServerConfig,
  nodeCapacity,
  validateVariableValue,
  type DaemonServerConfig,
  type DaemonServerState,
  type PowerAction,
  type RemoteCrash,
  type RuleViolation,
} from "@gsp/shared";
import {
  DaemonError,
  deleteDaemonBackup,
  deleteDaemonServer,
  fetchDaemonInstallLog,
  fetchDaemonServer,
  installDaemonServer,
  powerDaemonServer,
  sendDaemonCommand,
  putDaemonServer,
  type DaemonErrorKind,
} from "@gsp/shared/server";
import { Prisma, type Node, type ServerStatus } from "@gsp/db";
import { logActivity, type ActivityEvent } from "../activity";
import type { CurrentSession } from "../auth/session";
import { db } from "../db";
import { getRequestMeta } from "../request";
import { revokeConsoleAccess } from "./console";
import { dropServerDatabases } from "./databases";
import { daemonGitRepos } from "./git-repos";
import { daemonTarget } from "./nodes";
import { notify } from "./notifications";

export const SERVERS_PAGE_SIZE = 25;

/** Fehler des Daemons in einer Form, die die Oberfläche übersetzen kann. */
export interface DaemonFailure {
  kind: DaemonErrorKind;
  code: string | null;
  status: number | null;
  message: string;
}

export function toDaemonFailure(error: unknown): DaemonFailure {
  if (error instanceof DaemonError) {
    return { kind: error.kind, code: error.code, status: error.status, message: error.message };
  }
  return {
    kind: "invalid_response",
    code: null,
    status: null,
    message: error instanceof Error ? error.message : String(error),
  };
}

export type ServerError =
  | "not_found"
  | "owner_not_found"
  | "node_not_found"
  | "egg_not_found"
  | "allocation_unavailable"
  | "capacity_memory"
  | "capacity_disk"
  | "installing"
  | "importing"
  | "transferring"
  | "suspended"
  | "daemon";

export type ServerResult<T = undefined> =
  | ({ status: "ok" } & (T extends undefined ? object : { data: T }))
  | { status: "error"; error: ServerError; daemon?: DaemonFailure }
  | { status: "invalid_variables"; violations: Record<string, RuleViolation> };

// ───────────────────────────── Laden & Konfiguration ─────────────────────────────

const configInclude = {
  node: true,
  egg: { include: { variables: { orderBy: [{ sort: "asc" }, { name: "asc" }] } } },
  allocation: true,
  allocations: { orderBy: [{ ip: "asc" }, { port: "asc" }] },
  variables: true,
  gitRepos: { orderBy: { createdAt: "asc" } },
} satisfies Prisma.ServerInclude;

type ServerWithConfig = Prisma.ServerGetPayload<{ include: typeof configInclude }>;

/** Wert je Egg-Variable: gespeicherter Serverwert, sonst Standardwert des Eggs. */
export function effectiveVariables(server: Pick<ServerWithConfig, "egg" | "variables">) {
  const stored = new Map(server.variables.map((entry) => [entry.variableId, entry.value]));
  return server.egg.variables.map((variable) => ({
    ...variable,
    value: stored.get(variable.id) ?? variable.defaultValue,
  }));
}

/**
 * Konfiguration für den Daemon. Während eines Transfers gehören dem Server schon die Allocations der
 * Ziel-Node; jede Node bekommt nur ihre eigenen (nodeId bestimmt, für welche Node gebaut wird).
 */
export function serverDaemonConfig(server: ServerWithConfig): DaemonServerConfig {
  return buildDaemonServerConfig({
    uuid: server.uuid,
    suspended: server.status === "suspended",
    image: server.image,
    startup: server.startup,
    memory: server.memory,
    swap: server.swap,
    disk: server.disk,
    io: server.io,
    cpu: server.cpu,
    threads: server.threads,
    oomKiller: server.oomKiller,
    crashRestartEnabled: server.crashRestartEnabled,
    crashRestartMax: server.crashRestartMax,
    allocation: server.allocation,
    allocations: server.allocations.filter((entry) => entry.nodeId === server.nodeId),
    egg: server.egg,
    variables: effectiveVariables(server).map((variable) => ({
      envName: variable.envName,
      value: variable.value,
    })),
    git: daemonGitRepos(server.gitRepos),
  });
}

export type { ServerWithConfig };

export async function loadServer(id: string): Promise<ServerWithConfig | null> {
  return db().server.findUnique({ where: { id }, include: configInclude });
}

/** Schickt die aktuelle Konfiguration an den Daemon. */
async function pushConfig(server: ServerWithConfig): Promise<DaemonServerState> {
  return putDaemonServer(daemonTarget(server.node), serverDaemonConfig(server));
}

/**
 * Überträgt die Konfiguration; ist der Daemon nicht erreichbar, wird sie beim nächsten Start des Daemons
 * abgeholt. Liefert den Fehler zur Anzeige als Hinweis.
 */
export async function syncConfig(serverId: string): Promise<DaemonFailure | null> {
  const server = await loadServer(serverId);
  if (!server) {
    return null;
  }
  try {
    await pushConfig(server);
    return null;
  } catch (error) {
    return toDaemonFailure(error);
  }
}

// ───────────────────────────── Listen & Details ─────────────────────────────

export async function listServers(input: { query: string; page: number; ownerId?: string }) {
  const query = input.query.trim();
  const where: Prisma.ServerWhereInput = {
    ...(input.ownerId ? { ownerId: input.ownerId } : {}),
    ...(query
      ? {
          OR: [
            { name: { contains: query } },
            { shortId: { startsWith: query.toLowerCase() } },
            { uuid: { startsWith: query.toLowerCase() } },
            { externalId: query },
            { owner: { username: { contains: query } } },
            { owner: { email: { contains: query } } },
          ],
        }
      : {}),
  };
  const [total, items] = await Promise.all([
    db().server.count({ where }),
    db().server.findMany({
      where,
      orderBy: { createdAt: "desc" },
      skip: (input.page - 1) * SERVERS_PAGE_SIZE,
      take: SERVERS_PAGE_SIZE,
      include: {
        owner: { select: { id: true, username: true } },
        node: { select: { id: true, name: true } },
        egg: { select: { id: true, name: true } },
        allocation: { select: { ip: true, ipAlias: true, port: true } },
      },
    }),
  ]);
  return { total, items, pageCount: Math.max(1, Math.ceil(total / SERVERS_PAGE_SIZE)) };
}

export async function getServerDetail(id: string) {
  return db().server.findUnique({
    where: { id },
    include: {
      ...configInclude,
      owner: { select: { id: true, username: true, email: true } },
      node: { include: { location: { select: { short: true } } } },
      egg: {
        include: {
          nest: { select: { name: true } },
          variables: { orderBy: [{ sort: "asc" }, { name: "asc" }] },
        },
      },
    },
  });
}

export type ServerDetail = NonNullable<Awaited<ReturnType<typeof getServerDetail>>>;

/** Optionen für das Anlegen: Nutzer, Nodes mit freien Allocations, Eggs mit Variablen. */
export async function getServerFormOptions() {
  const [nodes, eggs] = await Promise.all([
    db().node.findMany({
      orderBy: { name: "asc" },
      select: {
        id: true,
        name: true,
        maintenance: true,
        location: { select: { short: true } },
        allocations: {
          where: { serverId: null },
          orderBy: [{ ip: "asc" }, { port: "asc" }],
          select: { id: true, ip: true, ipAlias: true, port: true },
          take: 2000,
        },
      },
    }),
    db().egg.findMany({
      orderBy: [{ nest: { name: "asc" } }, { name: "asc" }],
      select: {
        id: true,
        name: true,
        startup: true,
        dockerImages: true,
        nest: { select: { name: true } },
        variables: {
          orderBy: [{ sort: "asc" }, { name: "asc" }],
          select: { id: true, name: true, description: true, envName: true, defaultValue: true, rules: true },
        },
      },
    }),
  ]);
  return { nodes, eggs };
}

export async function searchUsers(query: string) {
  const trimmed = query.trim();
  return db().user.findMany({
    where: trimmed
      ? { OR: [{ username: { contains: trimmed } }, { email: { contains: trimmed } }] }
      : undefined,
    orderBy: { username: "asc" },
    take: 20,
    select: { id: true, username: true, email: true },
  });
}

/** Docker-Images eines Eggs als Liste { label, image }. */
export function eggImages(dockerImages: unknown): { label: string; image: string }[] {
  if (typeof dockerImages !== "object" || dockerImages === null || Array.isArray(dockerImages)) {
    return [];
  }
  return Object.entries(dockerImages as Record<string, unknown>)
    .filter((entry): entry is [string, string] => typeof entry[1] === "string")
    .map(([label, image]) => ({ label, image }));
}

// ───────────────────────────── Anlegen ─────────────────────────────

export interface ServerLimits {
  memory: number;
  swap: number;
  disk: number;
  io: number;
  cpu: number;
  threads: string | null;
  oomKiller: boolean;
  databaseLimit: number;
  allocationLimit: number;
  backupLimit: number;
}

export interface CreateServerInput extends ServerLimits {
  name: string;
  description: string | null;
  externalId: string | null;
  ownerId: string;
  nodeId: string;
  eggId: string;
  allocationId: string;
  additionalAllocationIds: string[];
  image: string;
  startup: string;
  variables: Record<string, string>;
  crashRestartEnabled: boolean;
  crashRestartMax: number;
}

/** Prüft Variablenwerte gegen die Regeln des Eggs. Fehlende Werte bekommen den Standardwert. */
export function checkVariables(
  variables: readonly { id: string; envName: string; defaultValue: string; rules: string }[],
  values: Record<string, string>,
):
  | { ok: true; values: { variableId: string; value: string }[] }
  | { ok: false; violations: Record<string, RuleViolation> } {
  const violations: Record<string, RuleViolation> = {};
  const result: { variableId: string; value: string }[] = [];
  for (const variable of variables) {
    const value = values[variable.envName] ?? variable.defaultValue;
    const violation = validateVariableValue(value, variable.rules);
    if (violation) {
      violations[variable.envName] = violation;
    }
    result.push({ variableId: variable.id, value });
  }
  return Object.keys(violations).length > 0 ? { ok: false, violations } : { ok: true, values: result };
}

class CreateAbort extends Error {
  constructor(readonly reason: ServerError) {
    super(reason);
  }
}

export async function capacityError(
  node: Pick<Node, "id" | "memory" | "memoryOverallocate" | "disk" | "diskOverallocate">,
  limits: { memory: number; disk: number },
  excludeServerId: string | null,
): Promise<ServerError | null> {
  const sums = await db().server.aggregate({
    where: { nodeId: node.id, ...(excludeServerId ? { id: { not: excludeServerId } } : {}) },
    _sum: { memory: true, disk: true },
  });
  if ((sums._sum.memory ?? 0) + limits.memory > nodeCapacity(node.memory, node.memoryOverallocate)) {
    return "capacity_memory";
  }
  if ((sums._sum.disk ?? 0) + limits.disk > nodeCapacity(node.disk, node.diskOverallocate)) {
    return "capacity_disk";
  }
  return null;
}

/**
 * Legt den Server an, reserviert die Allocations und startet die Installation auf der Node.
 * Lehnt der Daemon ab oder ist er nicht erreichbar, wird alles zurückgenommen.
 */
export async function createServer(
  actor: CurrentSession,
  input: CreateServerInput,
): Promise<ServerResult<{ id: string }>> {
  const [owner, node, egg] = await Promise.all([
    db().user.findUnique({ where: { id: input.ownerId }, select: { id: true } }),
    db().node.findUnique({ where: { id: input.nodeId } }),
    db().egg.findUnique({ where: { id: input.eggId }, include: { variables: true } }),
  ]);
  if (!owner) {
    return { status: "error", error: "owner_not_found" };
  }
  if (!node) {
    return { status: "error", error: "node_not_found" };
  }
  if (!egg) {
    return { status: "error", error: "egg_not_found" };
  }
  const variables = checkVariables(egg.variables, input.variables);
  if (!variables.ok) {
    return { status: "invalid_variables", violations: variables.violations };
  }
  const capacity = await capacityError(node, input, null);
  if (capacity) {
    return { status: "error", error: capacity };
  }

  const allocationIds = Array.from(new Set([input.allocationId, ...input.additionalAllocationIds]));
  let serverId: string;
  try {
    serverId = await db().$transaction(async (tx) => {
      let uuid = randomUUID();
      while ((await tx.server.count({ where: { shortId: uuid.slice(0, 8) } })) > 0) {
        uuid = randomUUID();
      }
      const free = await tx.allocation.count({
        where: { id: { in: allocationIds }, nodeId: node.id, serverId: null },
      });
      if (free !== allocationIds.length) {
        throw new CreateAbort("allocation_unavailable");
      }
      const server = await tx.server.create({
        data: {
          uuid,
          shortId: uuid.slice(0, 8),
          externalId: input.externalId,
          name: input.name,
          description: input.description,
          ownerId: owner.id,
          nodeId: node.id,
          eggId: egg.id,
          allocationId: input.allocationId,
          image: input.image,
          startup: input.startup,
          status: "installing",
          memory: input.memory,
          swap: input.swap,
          disk: input.disk,
          io: input.io,
          cpu: input.cpu,
          threads: input.threads,
          oomKiller: input.oomKiller,
          databaseLimit: input.databaseLimit,
          allocationLimit: input.allocationLimit,
          backupLimit: input.backupLimit,
          crashRestartEnabled: input.crashRestartEnabled,
          crashRestartMax: input.crashRestartMax,
          variables: { create: variables.values },
        },
      });
      // Bedingt reservieren: hat eine andere Anfrage eine Allocation inzwischen vergeben, bricht alles ab
      const reserved = await tx.allocation.updateMany({
        where: { id: { in: allocationIds }, nodeId: node.id, serverId: null },
        data: { serverId: server.id },
      });
      if (reserved.count !== allocationIds.length) {
        throw new CreateAbort("allocation_unavailable");
      }
      return server.id;
    });
  } catch (error) {
    if (error instanceof CreateAbort) {
      return { status: "error", error: error.reason };
    }
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      // allocationId ist eindeutig: die Haupt-Allocation gehört bereits einem anderen Server
      return { status: "error", error: "allocation_unavailable" };
    }
    throw error;
  }

  const server = await loadServer(serverId);
  if (!server) {
    return { status: "error", error: "not_found" };
  }
  try {
    const target = daemonTarget(server.node);
    await putDaemonServer(target, serverDaemonConfig(server));
    await installDaemonServer(target, server.uuid, false);
  } catch (error) {
    const failure = toDaemonFailure(error);
    await deleteDaemonServer(daemonTarget(server.node), server.uuid).catch(() => undefined);
    await db().$transaction([
      db().allocation.updateMany({ where: { serverId }, data: { serverId: null } }),
      db().server.delete({ where: { id: serverId } }),
    ]);
    return { status: "error", error: "daemon", daemon: failure };
  }

  const meta = await getRequestMeta();
  await logActivity({
    event: "admin:server.created",
    actorId: actor.user.id,
    serverId,
    ip: meta.ip,
    properties: { name: server.name, nodeId: node.id, eggId: egg.id, ownerId: owner.id },
  });
  return { status: "ok", data: { id: serverId } };
}

// ───────────────────────────── Ändern ─────────────────────────────

async function logServerEvent(
  actor: CurrentSession | null,
  event: ActivityEvent,
  serverId: string,
  properties: Prisma.InputJsonObject = {},
): Promise<void> {
  const meta = await getRequestMeta();
  await logActivity({ event, actorId: actor?.user.id ?? null, serverId, ip: meta.ip, properties });
}

/** Ergebnis einer Änderung: gespeichert, aber der Daemon hat die Konfiguration evtl. noch nicht. */
export type SavedResult =
  | { status: "ok"; pending: DaemonFailure | null }
  | { status: "error"; error: ServerError; daemon?: DaemonFailure }
  | { status: "invalid_variables"; violations: Record<string, RuleViolation> };

export async function updateServerDetails(
  actor: CurrentSession,
  id: string,
  input: { name: string; description: string | null; externalId: string | null; ownerId: string },
): Promise<SavedResult> {
  const server = await db().server.findUnique({ where: { id }, select: { id: true, ownerId: true } });
  if (!server) {
    return { status: "error", error: "not_found" };
  }
  if ((await db().user.count({ where: { id: input.ownerId } })) === 0) {
    return { status: "error", error: "owner_not_found" };
  }
  await db().server.update({ where: { id }, data: input });
  if (server.ownerId !== input.ownerId) {
    // Der bisherige Besitzer verliert sofort den Zugriff auf die Konsole.
    await revokeConsoleAccess(id, [server.ownerId]);
  }
  await logServerEvent(actor, "admin:server.updated", id, {
    section: "details",
    ...(server.ownerId !== input.ownerId ? { previousOwnerId: server.ownerId, ownerId: input.ownerId } : {}),
  });
  return { status: "ok", pending: null };
}

export interface BuildInput extends ServerLimits {
  allocationId: string;
  allocationIds: string[];
  crashRestartEnabled: boolean;
  crashRestartMax: number;
}

/** Ändert Limits und Allocations; Allocations werden atomar umgehängt. */
export async function updateServerBuild(
  actor: CurrentSession,
  id: string,
  input: BuildInput,
): Promise<SavedResult> {
  const server = await db().server.findUnique({ where: { id }, include: { node: true } });
  if (!server) {
    return { status: "error", error: "not_found" };
  }
  if (server.status === "transferring") {
    return { status: "error", error: "transferring" };
  }
  if (input.memory > server.memory || input.disk > server.disk) {
    const capacity = await capacityError(server.node, input, server.id);
    if (capacity) {
      return { status: "error", error: capacity };
    }
  }
  const wanted = Array.from(new Set([input.allocationId, ...input.allocationIds]));
  try {
    await db().$transaction(async (tx) => {
      const usable = await tx.allocation.count({
        where: { id: { in: wanted }, nodeId: server.nodeId, OR: [{ serverId: null }, { serverId: id }] },
      });
      if (usable !== wanted.length) {
        throw new CreateAbort("allocation_unavailable");
      }
      await tx.allocation.updateMany({
        where: { serverId: id, id: { notIn: wanted } },
        data: { serverId: null },
      });
      const claimed = await tx.allocation.updateMany({
        where: { id: { in: wanted }, nodeId: server.nodeId, OR: [{ serverId: null }, { serverId: id }] },
        data: { serverId: id },
      });
      if (claimed.count !== wanted.length) {
        throw new CreateAbort("allocation_unavailable");
      }
      await tx.server.update({
        where: { id },
        data: {
          allocationId: input.allocationId,
          memory: input.memory,
          swap: input.swap,
          disk: input.disk,
          io: input.io,
          cpu: input.cpu,
          threads: input.threads,
          oomKiller: input.oomKiller,
          databaseLimit: input.databaseLimit,
          allocationLimit: input.allocationLimit,
          backupLimit: input.backupLimit,
          crashRestartEnabled: input.crashRestartEnabled,
          crashRestartMax: input.crashRestartMax,
        },
      });
    });
  } catch (error) {
    if (error instanceof CreateAbort) {
      return { status: "error", error: error.reason };
    }
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      return { status: "error", error: "allocation_unavailable" };
    }
    throw error;
  }
  await logServerEvent(actor, "admin:server.updated", id, { section: "build" });
  return { status: "ok", pending: await syncConfig(id) };
}

/**
 * Ändert Startbefehl, Image und Variablen. `editableOnly` beschränkt Nutzer auf Variablen, die das Egg
 * als sichtbar und änderbar markiert.
 */
export async function updateServerStartup(
  actor: CurrentSession,
  id: string,
  input: { startup?: string; image?: string; variables: Record<string, string> },
  options: { editableOnly: boolean; event: ActivityEvent },
): Promise<SavedResult> {
  const server = await loadServer(id);
  if (!server) {
    return { status: "error", error: "not_found" };
  }
  // Die Ziel-Node hat die Konfiguration schon; eine Änderung käme dort nicht an
  if (server.status === "transferring") {
    return { status: "error", error: "transferring" };
  }
  const current = new Map(effectiveVariables(server).map((variable) => [variable.envName, variable.value]));
  const values: Record<string, string> = {};
  for (const variable of server.egg.variables) {
    const submitted = input.variables[variable.envName];
    const allowed = !options.editableOnly || (variable.userViewable && variable.userEditable);
    values[variable.envName] =
      allowed && submitted !== undefined
        ? submitted
        : (current.get(variable.envName) ?? variable.defaultValue);
  }
  const checked = checkVariables(server.egg.variables, values);
  if (!checked.ok) {
    return { status: "invalid_variables", violations: checked.violations };
  }
  const changed = server.egg.variables
    .filter((variable) => values[variable.envName] !== current.get(variable.envName))
    .map((variable) => variable.envName);
  await db().$transaction([
    ...checked.values.map((entry) =>
      db().serverVariable.upsert({
        where: { serverId_variableId: { serverId: id, variableId: entry.variableId } },
        create: { serverId: id, variableId: entry.variableId, value: entry.value },
        update: { value: entry.value },
      }),
    ),
    db().server.update({
      where: { id },
      data: {
        ...(input.startup !== undefined ? { startup: input.startup } : {}),
        ...(input.image !== undefined ? { image: input.image } : {}),
      },
    }),
  ]);
  await logServerEvent(actor, options.event, id, {
    section: "startup",
    variables: changed,
    ...(input.image !== undefined && input.image !== server.image ? { image: input.image } : {}),
    ...(input.startup !== undefined && input.startup !== server.startup ? { startupChanged: true } : {}),
  });
  return { status: "ok", pending: await syncConfig(id) };
}

// ───────────────────────────── Aktionen ─────────────────────────────

export async function reinstallServer(
  actor: CurrentSession,
  id: string,
  event: ActivityEvent,
): Promise<ServerResult> {
  const server = await loadServer(id);
  if (!server) {
    return { status: "error", error: "not_found" };
  }
  if (server.status === "installing") {
    return { status: "error", error: "installing" };
  }
  // Eine Neuinstallation würde die übernommenen Dateien überschreiben, solange sie noch bei Pelican liegen
  if (server.status === "importing") {
    return { status: "error", error: "importing" };
  }
  if (server.status === "transferring") {
    return { status: "error", error: "transferring" };
  }
  // Status vorher setzen: der Daemon kann das Ergebnis melden, bevor diese Anfrage zurückkommt
  const previous = server.status;
  if (previous !== "suspended") {
    await db().server.update({ where: { id }, data: { status: "installing" } });
  }
  try {
    const target = daemonTarget(server.node);
    await pushConfig(server);
    await installDaemonServer(target, server.uuid, true);
  } catch (error) {
    if (previous !== "suspended") {
      await db().server.update({ where: { id }, data: { status: previous } });
    }
    return { status: "error", error: "daemon", daemon: toDaemonFailure(error) };
  }
  await logServerEvent(actor, event, id);
  return { status: "ok" };
}

export async function setServerSuspended(
  actor: CurrentSession,
  id: string,
  suspended: boolean,
): Promise<SavedResult> {
  const server = await db().server.findUnique({ where: { id }, select: { status: true } });
  if (!server) {
    return { status: "error", error: "not_found" };
  }
  if (suspended === (server.status === "suspended")) {
    return { status: "ok", pending: null };
  }
  if (!suspended && server.status !== "suspended") {
    return { status: "ok", pending: null };
  }
  if (suspended && server.status === "installing") {
    return { status: "error", error: "installing" };
  }
  // Der Import setzt den Status am Ende selbst (inklusive einer Sperre aus Pelican)
  if (suspended && server.status === "importing") {
    return { status: "error", error: "importing" };
  }
  if (server.status === "transferring") {
    return { status: "error", error: "transferring" };
  }
  await db().server.update({ where: { id }, data: { status: suspended ? "suspended" : null } });
  await logServerEvent(actor, suspended ? "admin:server.suspended" : "admin:server.unsuspended", id);
  return { status: "ok", pending: await syncConfig(id) };
}

/**
 * Löscht beim Entfernen eines Servers seine Backups bei den Zielen (auch lokale auf der Node). Fehler werden
 * nur protokolliert, damit das Löschen des Servers nicht daran hängt.
 */
async function purgeServerBackups(server: { id: string; uuid: string; node: Node }): Promise<void> {
  const backups = await db().backup.findMany({ where: { serverId: server.id }, select: { uuid: true } });
  for (const backup of backups) {
    try {
      await deleteDaemonBackup(daemonTarget(server.node), server.uuid, backup.uuid);
    } catch (error) {
      if (!(error instanceof DaemonError && error.code === "backup_missing")) {
        console.warn(
          "Backup beim Löschen des Servers nicht entfernt",
          backup.uuid,
          toDaemonFailure(error).message,
        );
      }
    }
  }
}

/**
 * Löscht den Server auf der Node und im Panel. Mit force wird er im Panel auch gelöscht, wenn der Daemon
 * nicht erreichbar ist; Dateien bleiben dann auf der Node liegen.
 * Datenbanken auf den Hosts werden mitgelöscht; Fehler dabei werden nur protokolliert.
 */
export async function deleteServer(actor: CurrentSession, id: string, force: boolean): Promise<ServerResult> {
  const server = await db().server.findUnique({ where: { id }, include: { node: true } });
  if (!server) {
    return { status: "error", error: "not_found" };
  }
  // Erst den Transfer abbrechen; sonst blieben Dateien und Allocations auf der Ziel-Node zurück
  if (server.status === "transferring") {
    return { status: "error", error: "transferring" };
  }
  await purgeServerBackups(server);
  try {
    await deleteDaemonServer(daemonTarget(server.node), server.uuid);
  } catch (error) {
    const failure = toDaemonFailure(error);
    const gone = error instanceof DaemonError && error.code === "server_not_found";
    if (!gone && !force) {
      return { status: "error", error: "daemon", daemon: failure };
    }
  }
  for (const failure of await dropServerDatabases(id)) {
    console.warn("Datenbank beim Löschen des Servers nicht entfernt", failure.database, failure.error);
  }
  await db().$transaction([
    db().allocation.updateMany({ where: { serverId: id }, data: { serverId: null } }),
    db().server.delete({ where: { id } }),
  ]);
  const meta = await getRequestMeta();
  await logActivity({
    event: "admin:server.deleted",
    actorId: actor.user.id,
    ip: meta.ip,
    properties: { serverId: id, uuid: server.uuid, name: server.name, force },
  });
  return { status: "ok" };
}

const POWER_EVENTS: Record<PowerAction, ActivityEvent> = {
  start: "server:power.start",
  stop: "server:power.stop",
  restart: "server:power.restart",
  kill: "server:power.kill",
};

export async function sendPowerAction(
  actor: CurrentSession,
  id: string,
  action: PowerAction,
): Promise<ServerResult> {
  const server = await db().server.findUnique({ where: { id }, include: { node: true } });
  if (!server) {
    return { status: "error", error: "not_found" };
  }
  if (server.status === "importing") {
    return { status: "error", error: "importing" };
  }
  if (server.status === "transferring") {
    return { status: "error", error: "transferring" };
  }
  try {
    await powerDaemonServer(daemonTarget(server.node), server.uuid, action);
  } catch (error) {
    return { status: "error", error: "daemon", daemon: toDaemonFailure(error) };
  }
  await logServerEvent(actor, POWER_EVENTS[action], id);
  return { status: "ok" };
}

/** Höchstlänge eines Konsolenbefehls über die API (wie im Daemon) */
export const COMMAND_MAX_LENGTH = 4000;

/** Sendet einen Befehl an die Konsole (für die API; die Oberfläche nutzt den WebSocket). */
export async function sendServerCommand(
  actor: CurrentSession,
  id: string,
  command: string,
): Promise<ServerResult> {
  const server = await db().server.findUnique({ where: { id }, include: { node: true } });
  if (!server) {
    return { status: "error", error: "not_found" };
  }
  if (server.status === "importing") {
    return { status: "error", error: "importing" };
  }
  if (server.status === "suspended") {
    return { status: "error", error: "suspended" };
  }
  try {
    await sendDaemonCommand(daemonTarget(server.node), server.uuid, command);
  } catch (error) {
    return { status: "error", error: "daemon", daemon: toDaemonFailure(error) };
  }
  await logServerEvent(actor, "server:console.command", id, { command: command.slice(0, 200) });
  return { status: "ok" };
}

/** Zustand, wie ihn die Oberfläche anzeigt; der Panel-Status (Installation, Sperre) hat Vorrang. */
export interface LiveServerState {
  panelStatus: ServerStatus | null;
  daemon: DaemonServerState | null;
  console: string[];
  failure: DaemonFailure | null;
}

export async function getLiveServerState(id: string, withConsole: boolean): Promise<LiveServerState | null> {
  const server = await db().server.findUnique({ where: { id }, include: { node: true } });
  if (!server) {
    return null;
  }
  try {
    const detail = await fetchDaemonServer(daemonTarget(server.node), server.uuid, { timeoutMs: 4000 });
    const { console: lines, ...state } = detail;
    return { panelStatus: server.status, daemon: state, console: withConsole ? lines : [], failure: null };
  } catch (error) {
    return { panelStatus: server.status, daemon: null, console: [], failure: toDaemonFailure(error) };
  }
}

export async function getInstallLog(id: string) {
  const server = await db().server.findUnique({ where: { id }, include: { node: true } });
  if (!server) {
    return null;
  }
  try {
    return { log: await fetchDaemonInstallLog(daemonTarget(server.node), server.uuid), failure: null };
  } catch (error) {
    return { log: null, failure: toDaemonFailure(error) };
  }
}

// ───────────────────────────── Remote-API (Daemon → Panel) ─────────────────────────────

/** Konfigurationen aller Server einer Node, seitenweise für GET /api/remote/servers. */
export async function remoteServerPage(nodeId: string, page: number, pageSize: number) {
  const [total, servers] = await Promise.all([
    db().server.count({ where: { nodeId } }),
    db().server.findMany({
      where: { nodeId },
      orderBy: { id: "asc" },
      skip: (page - 1) * pageSize,
      take: pageSize,
      include: configInclude,
    }),
  ]);
  const configs: DaemonServerConfig[] = [];
  for (const server of servers) {
    try {
      configs.push(serverDaemonConfig(server));
    } catch (error) {
      console.error("Server-Konfiguration ungültig, nicht an den Daemon übergeben", server.uuid, error);
    }
  }
  return { servers: configs, page, totalPages: Math.ceil(total / pageSize) };
}

/** Ergebnis einer Installation, gemeldet vom Daemon der Node, auf der der Server liegt. */
export async function recordInstallResult(
  nodeId: string,
  uuid: string,
  result: { successful: boolean; reinstall: boolean },
): Promise<boolean> {
  const server = await db().server.findUnique({
    where: { uuid },
    select: { id: true, nodeId: true, status: true, name: true, shortId: true },
  });
  if (!server || server.nodeId !== nodeId) {
    return false;
  }
  if (server.status !== "suspended") {
    await db().server.update({
      where: { id: server.id },
      data: {
        status: result.successful ? null : result.reinstall ? "reinstall_failed" : "install_failed",
        ...(result.successful ? { installedAt: new Date() } : {}),
      },
    });
  } else if (result.successful) {
    await db().server.update({ where: { id: server.id }, data: { installedAt: new Date() } });
  }
  await logActivity({
    event: result.successful ? "server:install.completed" : "server:install.failed",
    serverId: server.id,
    properties: { reinstall: result.reinstall },
  });
  if (!result.successful) {
    await notify("server.install_failed", {
      serverId: server.id,
      data: { server: { name: server.name, shortId: server.shortId }, reinstall: result.reinstall },
    });
  }
  return true;
}

/** Der Daemon meldet einen Absturz: Eintrag im Aktivitätsprotokoll und Benachrichtigung. */
export async function recordCrash(nodeId: string, uuid: string, crash: RemoteCrash): Promise<boolean> {
  const server = await db().server.findUnique({
    where: { uuid },
    select: { id: true, nodeId: true, name: true, shortId: true },
  });
  if (!server || server.nodeId !== nodeId) {
    return false;
  }
  await logActivity({
    event: "server:crashed",
    serverId: server.id,
    properties: {
      code: crash.exitCode,
      oomKilled: crash.oomKilled,
      crashes: crash.crashes,
      restartIn: crash.restartIn,
    },
  });
  await notify("server.crashed", {
    serverId: server.id,
    data: {
      server: { name: server.name, shortId: server.shortId },
      exitCode: crash.exitCode,
      oomKilled: crash.oomKilled,
      crashes: crash.crashes,
      restartIn: crash.restartIn,
      at: crash.at,
    },
  });
  return true;
}
