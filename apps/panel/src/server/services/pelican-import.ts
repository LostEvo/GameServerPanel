import "server-only";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { createEggFromDefinition, Prisma, type ImportStatus, type ServerStatus } from "@gsp/db";
import {
  buildImportPlan,
  DEFAULT_LOCALE,
  defaultChoices,
  importChoicesSchema,
  parseEggFile,
  parsePasswordHashes,
  pelicanSnapshotSchema,
  SUPPORTED_LOCALES,
  type DaemonImportDirection,
  type DaemonImportStatus,
  type ImportChoices,
  type ImportPlan,
  type PelicanSnapshot,
  type PlanContext,
} from "@gsp/shared";
import {
  DaemonError,
  fetchDaemonImport,
  fetchPelicanSnapshot,
  forgetDaemonImport,
  PelicanError,
  startDaemonImport,
  type PelicanErrorKind,
} from "@gsp/shared/server";
import { logActivity } from "../activity";
import type { CurrentSession } from "../auth/session";
import { db } from "../db";
import { getRequestMeta } from "../request";
import { daemonTarget } from "./nodes";
import { syncConfig, toDaemonFailure, type DaemonFailure } from "./servers";

/**
 * Import aus Pelican (ARCHITECTURE.md §15/§25):
 *
 * 1. readPelican liest Nutzer, Nodes, Eggs und Server über die Application API und legt einen Lauf
 *    (ImportRun, PREVIEW) mit diesem Stand an. Der API-Schlüssel wird nicht gespeichert.
 * 2. Der Admin ordnet Nodes und Eggs zu und wählt die Server (saveImportChoices).
 * 3. applyImport legt alles in einer Transaktion an; Server bekommen den Status "importing" und behalten
 *    ihre UUID. Der Lauf ist danach RUNNING.
 * 4. Je Server übernimmt der Daemon die Dateien aus Pelican (moveServerFiles) oder gibt sie zurück.
 * 5. completeImportRun schließt den Lauf ab; danach gibt es keinen Rückweg zu Pelican mehr.
 */

/** Quellen, deren Läufe dieser Import verwaltet (ImportRun.source); beide haben dieselbe API. */
export const IMPORT_SOURCES = ["pelican", "pterodactyl"] as const;
export type ImportPanel = (typeof IMPORT_SOURCES)[number];

function importPanel(source: string): ImportPanel {
  return source === "pterodactyl" ? "pterodactyl" : "pelican";
}
/** Nest für Eggs, die 1:1 aus dem alten Panel übernommen werden */
export const IMPORT_NEST_NAMES: Record<ImportPanel, string> = {
  pelican: "Pelican",
  pterodactyl: "Pterodactyl",
};

// ───────────────────────────── Gespeicherte Daten ─────────────────────────────

const previewReportSchema = z.object({
  snapshot: pelicanSnapshotSchema,
  /** E-Mail (klein) → bcrypt-Hash; wird beim Übernehmen oder Verwerfen gelöscht */
  passwordHashes: z.record(z.string(), z.string()),
  invalidPasswordLines: z.number().int().nonnegative(),
});

const createdServerSchema = z.object({
  pelicanId: z.number().int(),
  serverId: z.string(),
  uuid: z.string(),
  name: z.string(),
  /** In Pelican gesperrt: nach der Übernahme der Dateien wird der Server hier gesperrt */
  suspended: z.boolean(),
});

const appliedReportSchema = z.object({
  url: z.string(),
  fetchedAt: z.string(),
  appliedAt: z.string(),
  completedAt: z.string().nullable(),
  summary: z.object({
    usersCreated: z.number().int(),
    usersMatched: z.number().int(),
    usersWithPassword: z.number().int(),
    eggsCreated: z.number().int(),
    allocationsCreated: z.number().int(),
    servers: z.number().int(),
  }),
});
export type ImportSummary = z.infer<typeof appliedReportSchema>["summary"];

const mappingSchema = z.object({
  choices: importChoicesSchema,
  created: z
    .object({
      users: z.record(z.string(), z.string()),
      eggs: z.record(z.string(), z.string()),
      servers: z.array(createdServerSchema),
    })
    .nullable(),
});
type Mapping = z.infer<typeof mappingSchema>;
type CreatedServer = z.infer<typeof createdServerSchema>;

function toJson(value: unknown): Prisma.InputJsonValue {
  return value as Prisma.InputJsonValue;
}

// ───────────────────────────── Fehler ─────────────────────────────

export type ImportError =
  "not_found" | "invalid_state" | "not_ready" | "server_not_found" | "files_pending" | "daemon";

export type ImportResult<T = undefined> =
  | ({ ok: true } & (T extends undefined ? object : { data: T }))
  | { ok: false; error: ImportError; daemon?: DaemonFailure; detail?: string };

export type PelicanReadResult =
  { ok: true; runId: string } | { ok: false; kind: PelicanErrorKind; status: number | null };

// ───────────────────────────── Lesen ─────────────────────────────

export interface ImportRunListItem {
  id: string;
  panel: ImportPanel;
  status: ImportStatus;
  sourceUrl: string;
  servers: number;
  createdAt: Date;
  updatedAt: Date;
}

export async function listImportRuns(): Promise<ImportRunListItem[]> {
  const runs = await db().importRun.findMany({
    where: { source: { in: [...IMPORT_SOURCES] } },
    orderBy: { createdAt: "desc" },
    take: 50,
  });
  return runs.map((run) => {
    const mapping = mappingSchema.safeParse(run.mapping);
    let servers = 0;
    if (mapping.success) {
      servers = mapping.data.created
        ? mapping.data.created.servers.length
        : Object.values(mapping.data.choices.servers).filter(Boolean).length;
    }
    return {
      id: run.id,
      panel: importPanel(run.source),
      status: run.status,
      sourceUrl: run.sourceUrl,
      servers,
      createdAt: run.createdAt,
      updatedAt: run.updatedAt,
    };
  });
}

/**
 * Liest den aktuellen Stand aus Pelican und legt einen neuen Lauf in der Vorschau an. Die optionale Liste
 * der Passwort-Hashes stammt aus der Datenbank von Pelican (die API liefert keine Hashes).
 */
export async function readPelican(
  actor: CurrentSession,
  input: { url: string; apiKey: string; passwordHashes: string },
): Promise<PelicanReadResult> {
  let snapshot: PelicanSnapshot;
  try {
    snapshot = await fetchPelicanSnapshot(input.url, input.apiKey);
  } catch (error) {
    if (error instanceof PelicanError) {
      return { ok: false, kind: error.kind, status: error.status };
    }
    throw error;
  }
  const hashes = parsePasswordHashes(input.passwordHashes);
  const context = await planContext(db());
  const choices = defaultChoices(snapshot, context);
  const run = await db().importRun.create({
    data: {
      source: snapshot.source ?? "pelican",
      sourceUrl: snapshot.url.slice(0, 512),
      status: "PREVIEW",
      mapping: toJson({ choices, created: null } satisfies Mapping),
      report: toJson({
        snapshot,
        passwordHashes: Object.fromEntries(hashes.hashes),
        invalidPasswordLines: hashes.invalidLines,
      } satisfies z.infer<typeof previewReportSchema>),
    },
    select: { id: true },
  });
  const meta = await getRequestMeta();
  await logActivity({
    event: "admin:import.read",
    actorId: actor.user.id,
    ip: meta.ip,
    properties: {
      runId: run.id,
      panel: snapshot.source ?? "pelican",
      url: snapshot.url,
      servers: snapshot.servers.length,
      users: snapshot.users.length,
      eggs: snapshot.eggs.length,
      passwordHashes: hashes.hashes.size,
    },
  });
  return { ok: true, runId: run.id };
}

type Client = ReturnType<typeof db> | Prisma.TransactionClient;

/** Stand der eigenen Datenbank, gegen den die Vorschau gerechnet wird. */
async function planContext(client: Client): Promise<PlanContext> {
  const [users, eggs, nodes, servers] = await Promise.all([
    client.user.findMany({ select: { id: true, email: true, username: true } }),
    client.egg.findMany({
      select: {
        id: true,
        uuid: true,
        name: true,
        nest: { select: { name: true } },
        variables: { select: { envName: true } },
      },
      orderBy: [{ nest: { name: "asc" } }, { name: "asc" }],
    }),
    client.node.findMany({
      select: {
        id: true,
        name: true,
        fqdn: true,
        allocations: { select: { id: true, ip: true, port: true, serverId: true } },
      },
      orderBy: { name: "asc" },
    }),
    client.server.findMany({ select: { uuid: true, shortId: true } }),
  ]);
  return {
    users,
    eggs: eggs.map((egg) => ({
      id: egg.id,
      uuid: egg.uuid,
      name: egg.name,
      nestName: egg.nest.name,
      envNames: egg.variables.map((variable) => variable.envName),
    })),
    nodes,
    servers,
  };
}

export interface ImportPreview {
  id: string;
  panel: ImportPanel;
  sourceUrl: string;
  fetchedAt: string;
  createdAt: Date;
  plan: ImportPlan;
  choices: ImportChoices;
  counts: { users: number; nodes: number; eggs: number; servers: number };
  pelicanNodes: { id: number; name: string; fqdn: string }[];
  pelicanUsers: { id: number; email: string; username: string }[];
  passwordHashes: number;
  invalidPasswordLines: number;
  options: {
    nodes: { id: string; name: string; fqdn: string }[];
    eggs: { id: string; label: string }[];
  };
}

export interface ImportDashboardRow {
  pelicanId: number;
  serverId: string | null;
  uuid: string;
  name: string;
  shortId: string | null;
  nodeName: string | null;
  panelStatus: ServerStatus | null;
  pelicanSuspended: boolean;
  daemon: DaemonImportStatus | null;
  failure: DaemonFailure | null;
}

export interface ImportDashboard {
  id: string;
  panel: ImportPanel;
  status: ImportStatus;
  sourceUrl: string;
  createdAt: Date;
  appliedAt: string;
  completedAt: string | null;
  summary: ImportSummary;
  rows: ImportDashboardRow[];
  /** Alle noch vorhandenen Server haben ihre Dateien auf der Node */
  completable: boolean;
}

export type ImportRunView =
  | { kind: "preview"; preview: ImportPreview }
  | { kind: "dashboard"; dashboard: ImportDashboard }
  | { kind: "broken"; id: string; status: ImportStatus };

async function loadRun(id: string) {
  const run = await db().importRun.findUnique({ where: { id } });
  if (!run || !(IMPORT_SOURCES as readonly string[]).includes(run.source)) {
    return null;
  }
  return run;
}

export async function getImportRun(id: string): Promise<ImportRunView | null> {
  const run = await loadRun(id);
  if (!run) {
    return null;
  }
  const mapping = mappingSchema.safeParse(run.mapping);
  if (!mapping.success) {
    return { kind: "broken", id: run.id, status: run.status };
  }
  if (run.status === "PREVIEW") {
    const report = previewReportSchema.safeParse(run.report);
    if (!report.success) {
      return { kind: "broken", id: run.id, status: run.status };
    }
    return { kind: "preview", preview: await buildPreview(run, report.data, mapping.data.choices) };
  }
  const report = appliedReportSchema.safeParse(run.report);
  if (!report.success || !mapping.data.created) {
    return { kind: "broken", id: run.id, status: run.status };
  }
  return {
    kind: "dashboard",
    dashboard: await buildDashboard(run, report.data, mapping.data.created.servers),
  };
}

async function buildPreview(
  run: { id: string; source: string; sourceUrl: string; createdAt: Date },
  report: z.infer<typeof previewReportSchema>,
  choices: ImportChoices,
): Promise<ImportPreview> {
  const context = await planContext(db());
  const hashes = new Set(Object.keys(report.passwordHashes));
  const plan = buildImportPlan(report.snapshot, context, choices, hashes);
  const { snapshot } = report;
  return {
    id: run.id,
    panel: importPanel(run.source),
    sourceUrl: run.sourceUrl,
    fetchedAt: snapshot.fetchedAt,
    createdAt: run.createdAt,
    plan,
    choices,
    counts: {
      users: snapshot.users.length,
      nodes: snapshot.nodes.length,
      eggs: snapshot.eggs.length,
      servers: snapshot.servers.length,
    },
    pelicanNodes: snapshot.nodes.map((node) => ({ id: node.id, name: node.name, fqdn: node.fqdn })),
    pelicanUsers: snapshot.users.map((user) => ({ id: user.id, email: user.email, username: user.username })),
    passwordHashes: hashes.size,
    invalidPasswordLines: report.invalidPasswordLines,
    options: {
      nodes: context.nodes.map((node) => ({ id: node.id, name: node.name, fqdn: node.fqdn })),
      eggs: context.eggs.map((egg) => ({ id: egg.id, label: `${egg.nestName} / ${egg.name}` })),
    },
  };
}

/**
 * Stand der Server eines übernommenen Laufs. Meldet der Daemon, dass die Dateien angekommen sind, wird der
 * Server freigegeben (bzw. gesperrt, wenn er in Pelican gesperrt war).
 */
async function buildDashboard(
  run: { id: string; source: string; status: ImportStatus; sourceUrl: string; createdAt: Date },
  report: z.infer<typeof appliedReportSchema>,
  created: CreatedServer[],
): Promise<ImportDashboard> {
  const servers = await db().server.findMany({
    where: { id: { in: created.map((entry) => entry.serverId) } },
    include: { node: true },
  });
  const byId = new Map(servers.map((server) => [server.id, server]));
  const rows = await Promise.all(
    created.map(async (entry): Promise<ImportDashboardRow> => {
      const server = byId.get(entry.serverId);
      if (!server) {
        return {
          pelicanId: entry.pelicanId,
          serverId: null,
          uuid: entry.uuid,
          name: entry.name,
          shortId: null,
          nodeName: null,
          panelStatus: null,
          pelicanSuspended: entry.suspended,
          daemon: null,
          failure: null,
        };
      }
      let daemon: DaemonImportStatus | null = null;
      let failure: DaemonFailure | null = null;
      try {
        daemon = await fetchDaemonImport(daemonTarget(server.node), server.uuid, { timeoutMs: 4000 });
      } catch (error) {
        failure = toDaemonFailure(error);
      }
      let panelStatus = server.status;
      if (daemon?.state === "imported" && panelStatus === "importing") {
        panelStatus = await releaseServer(server.id, entry);
      }
      return {
        pelicanId: entry.pelicanId,
        serverId: server.id,
        uuid: server.uuid,
        name: server.name,
        shortId: server.shortId,
        nodeName: server.node.name,
        panelStatus,
        pelicanSuspended: entry.suspended,
        daemon,
        failure,
      };
    }),
  );
  return {
    id: run.id,
    panel: importPanel(run.source),
    status: run.status,
    sourceUrl: run.sourceUrl,
    createdAt: run.createdAt,
    appliedAt: report.appliedAt,
    completedAt: report.completedAt,
    summary: report.summary,
    rows,
    completable: rows.every((row) => row.serverId === null || isSettled(row)),
  };
}

/** Dateien liegen auf der Node, oder der Import des Servers ist bereits abgeschlossen. */
function isSettled(row: ImportDashboardRow): boolean {
  if (!row.daemon) {
    return false;
  }
  if (row.daemon.state === "imported") {
    return true;
  }
  return row.daemon.state === "none" && row.panelStatus !== "importing" && !row.daemon.source.exists;
}

/** Gibt einen Server frei, sobald seine Dateien auf der Node liegen. */
async function releaseServer(serverId: string, entry: CreatedServer): Promise<ServerStatus | null> {
  const status: ServerStatus | null = entry.suspended ? "suspended" : null;
  const updated = await db().server.updateMany({
    where: { id: serverId, status: "importing" },
    data: { status },
  });
  if (updated.count === 1) {
    if (entry.suspended) {
      // Die Sperre muss auch der Daemon kennen
      await syncConfig(serverId);
    }
    await logActivity({ event: "admin:server.import.ready", serverId, properties: { uuid: entry.uuid } });
    return status;
  }
  const current = await db().server.findUnique({ where: { id: serverId }, select: { status: true } });
  return current?.status ?? null;
}

// ───────────────────────────── Vorschau bearbeiten ─────────────────────────────

/** Übernimmt die Entscheidungen des Admins; nur bekannte Nodes, Eggs und Server werden berücksichtigt. */
export async function saveImportChoices(id: string, input: ImportChoices): Promise<ImportResult> {
  const run = await loadRun(id);
  if (!run) {
    return { ok: false, error: "not_found" };
  }
  if (run.status !== "PREVIEW") {
    return { ok: false, error: "invalid_state" };
  }
  const report = previewReportSchema.safeParse(run.report);
  if (!report.success) {
    return { ok: false, error: "invalid_state" };
  }
  const { snapshot } = report.data;
  const choices: ImportChoices = { nodes: {}, eggs: {}, servers: {} };
  for (const node of snapshot.nodes) {
    choices.nodes[String(node.id)] = input.nodes[String(node.id)] ?? null;
  }
  for (const egg of snapshot.eggs) {
    choices.eggs[String(egg.id)] = input.eggs[String(egg.id)] ?? null;
  }
  for (const server of snapshot.servers) {
    choices.servers[String(server.id)] = input.servers[String(server.id)] ?? false;
  }
  const updated = await db().importRun.updateMany({
    where: { id, status: "PREVIEW" },
    data: { mapping: toJson({ choices, created: null } satisfies Mapping) },
  });
  return updated.count === 1 ? { ok: true } : { ok: false, error: "invalid_state" };
}

/** Verwirft einen Lauf in der Vorschau (mit den hinterlegten Passwort-Hashes). */
export async function discardImportRun(actor: CurrentSession, id: string): Promise<ImportResult> {
  const deleted = await db().importRun.deleteMany({
    where: { id, source: { in: [...IMPORT_SOURCES] }, status: "PREVIEW" },
  });
  if (deleted.count === 0) {
    return { ok: false, error: (await loadRun(id)) ? "invalid_state" : "not_found" };
  }
  const meta = await getRequestMeta();
  await logActivity({
    event: "admin:import.discarded",
    actorId: actor.user.id,
    ip: meta.ip,
    properties: { runId: id },
  });
  return { ok: true };
}

// ───────────────────────────── Übernehmen ─────────────────────────────

class ApplyAbort extends Error {
  constructor(
    readonly reason: ImportError,
    readonly detail?: string,
  ) {
    super(reason);
  }
}

function locale(language: string | null | undefined): string {
  const short = (language ?? "").slice(0, 2).toLowerCase();
  return (SUPPORTED_LOCALES as readonly string[]).includes(short) ? short : DEFAULT_LOCALE;
}

/** Freier Egg-Name im Nest: bei Kollision mit Nummer. */
async function freeEggName(tx: Prisma.TransactionClient, nestId: string, name: string): Promise<string> {
  const base = name.slice(0, 64);
  if (!(await tx.egg.findFirst({ where: { nestId, name: base }, select: { id: true } }))) {
    return base;
  }
  for (let n = 2; ; n += 1) {
    const suffix = ` (${n})`;
    const candidate = base.slice(0, 64 - suffix.length) + suffix;
    if (!(await tx.egg.findFirst({ where: { nestId, name: candidate }, select: { id: true } }))) {
      return candidate;
    }
  }
}

async function importNest(tx: Prisma.TransactionClient, panel: ImportPanel): Promise<string> {
  const name = IMPORT_NEST_NAMES[panel];
  const existing = await tx.nest.findUnique({ where: { name }, select: { id: true } });
  if (existing) {
    return existing.id;
  }
  const nest = await tx.nest.create({
    data: {
      uuid: randomUUID(),
      name,
      author: `import@${panel}`,
      description: `Eggs, die beim Import aus ${name} übernommen wurden.`,
    },
    select: { id: true },
  });
  return nest.id;
}

/**
 * Legt Nutzer, Eggs, Allocations und Server an (alles oder nichts). Die Server sind danach im Status
 * "importing": Sie laufen noch unter Pelican, bis ihre Dateien übernommen wurden.
 */
export async function applyImport(
  actor: CurrentSession,
  id: string,
): Promise<ImportResult<{ servers: number; pending: number }>> {
  const run = await loadRun(id);
  if (!run) {
    return { ok: false, error: "not_found" };
  }
  const report = previewReportSchema.safeParse(run.report);
  const mapping = mappingSchema.safeParse(run.mapping);
  if (run.status !== "PREVIEW" || !report.success || !mapping.success) {
    return { ok: false, error: "invalid_state" };
  }
  const { snapshot, passwordHashes } = report.data;
  const { choices } = mapping.data;
  const appliedAt = new Date().toISOString();

  let created: NonNullable<Mapping["created"]>;
  let summary: ImportSummary;
  try {
    ({ created, summary } = await db().$transaction(
      async (tx) => {
        // Sperre: nur eine Anfrage übernimmt den Lauf
        const locked = await tx.importRun.updateMany({
          where: { id, status: "PREVIEW" },
          data: { status: "RUNNING" },
        });
        if (locked.count !== 1) {
          throw new ApplyAbort("invalid_state");
        }
        const plan = buildImportPlan(
          snapshot,
          await planContext(tx),
          choices,
          new Set(Object.keys(passwordHashes)),
        );
        if (!plan.ready) {
          throw new ApplyAbort("not_ready");
        }
        const included = plan.servers.filter((server) => server.include);

        // Nutzer: vorhandene über die E-Mail, neue mit dem bcrypt-Hash aus Pelican (falls angegeben)
        const users: Record<string, string> = {};
        const pelicanUsers = new Map(snapshot.users.map((user) => [user.id, user]));
        let usersCreated = 0;
        let usersWithPassword = 0;
        for (const user of plan.users) {
          if (user.existingUserId) {
            users[String(user.pelicanId)] = user.existingUserId;
            continue;
          }
          const hash = passwordHashes[user.email] ?? null;
          const source = pelicanUsers.get(user.pelicanId);
          const createdUser = await tx.user.create({
            data: {
              email: user.email,
              username: user.username,
              passwordHash: hash,
              passwordChangedAt: hash ? new Date() : null,
              locale: locale(source?.language),
            },
            select: { id: true },
          });
          users[String(user.pelicanId)] = createdUser.id;
          usersCreated += 1;
          if (hash) {
            usersWithPassword += 1;
          }
        }

        // Eggs: vorhandene zuordnen oder den Export 1:1 übernehmen
        const eggs: Record<string, string> = {};
        let eggsCreated = 0;
        let nestId: string | null = null;
        for (const egg of plan.eggs) {
          if (egg.usedBy === 0 || !egg.choice) {
            continue;
          }
          if (egg.choice.mode === "existing") {
            eggs[String(egg.pelicanId)] = egg.choice.eggId;
            continue;
          }
          const source = snapshot.eggs.find((entry) => entry.id === egg.pelicanId);
          const parsed = parseEggFile(source?.exportText ?? "");
          if (!parsed.ok) {
            throw new ApplyAbort("not_ready", egg.name);
          }
          nestId ??= await importNest(tx, importPanel(run.source));
          const definition = { ...parsed.egg, name: await freeEggName(tx, nestId, parsed.egg.name) };
          const uuidTaken =
            definition.uuid !== null && (await tx.egg.count({ where: { uuid: definition.uuid } })) > 0;
          const createdEgg = await createEggFromDefinition(tx, {
            nestId,
            uuid: definition.uuid && !uuidTaken ? definition.uuid : randomUUID(),
            definition,
          });
          eggs[String(egg.pelicanId)] = createdEgg.id;
          eggsCreated += 1;
        }

        const eggVariables = await tx.eggVariable.findMany({
          where: { eggId: { in: Object.values(eggs) } },
          select: { id: true, eggId: true, envName: true },
        });

        // Server mit gleicher UUID, Allocations, Variablen und Sub-Usern
        const servers: CreatedServer[] = [];
        let allocationsCreated = 0;
        for (const server of included) {
          const nodeId = server.nodeId;
          const eggId = eggs[String(server.pelicanEggId)];
          const ownerId = users[String(server.ownerPelicanId)];
          if (!nodeId || !eggId || !ownerId) {
            throw new ApplyAbort("not_ready", server.name);
          }
          const allocationIds: string[] = [];
          for (const allocation of server.allocations) {
            if (allocation.existingId) {
              allocationIds.push(allocation.existingId);
              continue;
            }
            const createdAllocation = await tx.allocation.create({
              data: {
                nodeId,
                ip: allocation.ip,
                port: allocation.port,
                ipAlias: allocation.alias?.slice(0, 191) ?? null,
                notes: allocation.notes?.slice(0, 255) ?? null,
              },
              select: { id: true },
            });
            allocationIds.push(createdAllocation.id);
            allocationsCreated += 1;
          }
          const primaryId = allocationIds[0];
          if (!primaryId) {
            throw new ApplyAbort("not_ready", server.name);
          }
          const externalTaken =
            server.externalId !== null &&
            (await tx.server.count({ where: { externalId: server.externalId } })) > 0;
          const variables = eggVariables
            .filter(
              (variable) => variable.eggId === eggId && server.variables[variable.envName] !== undefined,
            )
            .map((variable) => ({
              variableId: variable.id,
              value: server.variables[variable.envName] ?? "",
            }));
          const createdServer = await tx.server.create({
            data: {
              uuid: server.uuid,
              shortId: server.shortId,
              externalId: externalTaken ? null : server.externalId,
              name: server.name,
              description: server.description,
              ownerId,
              nodeId,
              eggId,
              allocationId: primaryId,
              image: server.image,
              startup: server.startup,
              status: "importing",
              memory: server.limits.memory,
              swap: server.limits.swap,
              disk: server.limits.disk,
              io: server.limits.io,
              cpu: server.limits.cpu,
              threads: server.limits.threads,
              oomKiller: server.limits.oomKiller,
              databaseLimit: server.limits.databaseLimit,
              allocationLimit: server.limits.allocationLimit,
              backupLimit: server.limits.backupLimit,
              importedFrom: server.uuid,
              installedAt: new Date(),
              variables: { create: variables },
            },
            select: { id: true },
          });
          const reserved = await tx.allocation.updateMany({
            where: { id: { in: allocationIds }, nodeId, serverId: null },
            data: { serverId: createdServer.id },
          });
          if (reserved.count !== allocationIds.length) {
            throw new ApplyAbort("not_ready", server.name);
          }
          for (const subuser of server.subusers) {
            const userId = users[String(subuser.pelicanUserId)];
            if (!userId || userId === ownerId) {
              continue;
            }
            await tx.subuser.upsert({
              where: { serverId_userId: { serverId: createdServer.id, userId } },
              create: { serverId: createdServer.id, userId, permissions: subuser.permissions },
              update: { permissions: subuser.permissions },
            });
          }
          servers.push({
            pelicanId: server.pelicanId,
            serverId: createdServer.id,
            uuid: server.uuid,
            name: server.name,
            suspended: server.suspended,
          });
        }

        const result = {
          created: { users, eggs, servers },
          summary: {
            usersCreated,
            usersMatched: plan.users.length - usersCreated,
            usersWithPassword,
            eggsCreated,
            allocationsCreated,
            servers: servers.length,
          },
        };
        // Vorschau-Daten (inklusive Passwort-Hashes) werden durch die Zusammenfassung ersetzt
        await tx.importRun.update({
          where: { id },
          data: {
            mapping: toJson({ choices, created: result.created } satisfies Mapping),
            report: toJson({
              url: snapshot.url,
              fetchedAt: snapshot.fetchedAt,
              appliedAt,
              completedAt: null,
              summary: result.summary,
            } satisfies z.infer<typeof appliedReportSchema>),
          },
        });
        return result;
      },
      { maxWait: 10_000, timeout: 120_000 },
    ));
  } catch (error) {
    if (error instanceof ApplyAbort) {
      return { ok: false, error: error.reason, ...(error.detail ? { detail: error.detail } : {}) };
    }
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      // Inzwischen anderweitig vergeben (UUID, Kurz-ID, Allocation, Benutzername oder E-Mail)
      return { ok: false, error: "not_ready" };
    }
    throw error;
  }

  // Konfiguration an die Daemons; nicht erreichbare holen sie beim nächsten Start ab
  let pending = 0;
  for (const server of created.servers) {
    if (await syncConfig(server.serverId)) {
      pending += 1;
    }
  }
  const meta = await getRequestMeta();
  await logActivity({
    event: "admin:import.applied",
    actorId: actor.user.id,
    ip: meta.ip,
    properties: { runId: id, ...summary },
  });
  for (const server of created.servers) {
    await logActivity({
      event: "admin:server.created",
      actorId: actor.user.id,
      serverId: server.serverId,
      ip: meta.ip,
      properties: { name: server.name, source: "pelican", uuid: server.uuid },
    });
  }
  return { ok: true, data: { servers: created.servers.length, pending } };
}

// ───────────────────────────── Dateien ─────────────────────────────

async function runningRun(id: string) {
  const run = await loadRun(id);
  if (!run) {
    return { ok: false as const, error: "not_found" as const };
  }
  const mapping = mappingSchema.safeParse(run.mapping);
  if (run.status !== "RUNNING" || !mapping.success || !mapping.data.created) {
    return { ok: false as const, error: "invalid_state" as const };
  }
  return { ok: true as const, run, mapping: mapping.data, created: mapping.data.created };
}

/**
 * Übernimmt die Dateien eines Servers aus Pelican (import) oder gibt sie zurück (revert). Der Daemon prüft,
 * dass der Pelican-Container gestoppt ist, und arbeitet im Hintergrund; den Fortschritt zeigt die Übersicht.
 */
export async function moveServerFiles(
  actor: CurrentSession,
  runId: string,
  serverId: string,
  direction: DaemonImportDirection,
): Promise<ImportResult> {
  const loaded = await runningRun(runId);
  if (!loaded.ok) {
    return { ok: false, error: loaded.error };
  }
  const entry = loaded.created.servers.find((server) => server.serverId === serverId);
  if (!entry) {
    return { ok: false, error: "server_not_found" };
  }
  const server = await db().server.findUnique({ where: { id: serverId }, include: { node: true } });
  if (!server) {
    return { ok: false, error: "server_not_found" };
  }
  const target = daemonTarget(server.node);
  if (direction === "import") {
    if (server.status !== "importing") {
      return { ok: false, error: "invalid_state" };
    }
    // Der Daemon muss den Server kennen, bevor er die Dateien übernimmt
    const pending = await syncConfig(serverId);
    if (pending) {
      return { ok: false, error: "daemon", daemon: pending };
    }
    try {
      await startDaemonImport(target, server.uuid, "import");
    } catch (error) {
      return { ok: false, error: "daemon", daemon: toDaemonFailure(error) };
    }
  } else {
    if (server.status !== null && server.status !== "suspended" && server.status !== "importing") {
      return { ok: false, error: "invalid_state" };
    }
    // Erst der Daemon (er lehnt ab, solange der Server läuft), dann der Status: so gibt die Übersicht den
    // Server nicht versehentlich wieder frei, solange die Dateien noch hier liegen.
    try {
      await startDaemonImport(target, server.uuid, "revert");
    } catch (error) {
      return { ok: false, error: "daemon", daemon: toDaemonFailure(error) };
    }
    await db().server.update({ where: { id: serverId }, data: { status: "importing" } });
  }
  const meta = await getRequestMeta();
  await logActivity({
    event: "admin:server.import.started",
    actorId: actor.user.id,
    serverId,
    ip: meta.ip,
    properties: { runId, direction, uuid: server.uuid },
  });
  return { ok: true };
}

/**
 * Schließt den Lauf ab: Alle noch vorhandenen Server müssen ihre Dateien auf der Node haben. Danach ist der
 * Rückweg zu Pelican geschlossen; Pelican und Wings können entfernt werden.
 */
export async function completeImportRun(actor: CurrentSession, id: string): Promise<ImportResult> {
  const loaded = await runningRun(id);
  if (!loaded.ok) {
    return { ok: false, error: loaded.error };
  }
  const report = appliedReportSchema.safeParse(loaded.run.report);
  if (!report.success) {
    return { ok: false, error: "invalid_state" };
  }
  const dashboard = await buildDashboard(loaded.run, report.data, loaded.created.servers);
  const open = dashboard.rows.filter((row) => row.serverId !== null && !isSettled(row));
  if (open.length > 0) {
    return { ok: false, error: "files_pending", detail: open.map((row) => row.name).join(", ") };
  }
  const servers = await db().server.findMany({
    where: { id: { in: loaded.created.servers.map((entry) => entry.serverId) } },
    include: { node: true },
  });
  for (const server of servers) {
    try {
      await forgetDaemonImport(daemonTarget(server.node), server.uuid);
    } catch (error) {
      const gone = error instanceof DaemonError && error.code === "server_not_found";
      if (!gone) {
        return { ok: false, error: "daemon", daemon: toDaemonFailure(error), detail: server.name };
      }
    }
  }
  const completedAt = new Date().toISOString();
  const updated = await db().importRun.updateMany({
    where: { id, status: "RUNNING" },
    data: {
      status: "COMPLETED",
      report: toJson({ ...report.data, completedAt } satisfies z.infer<typeof appliedReportSchema>),
    },
  });
  if (updated.count !== 1) {
    return { ok: false, error: "invalid_state" };
  }
  const meta = await getRequestMeta();
  await logActivity({
    event: "admin:import.completed",
    actorId: actor.user.id,
    ip: meta.ip,
    properties: { runId: id, servers: servers.length },
  });
  return { ok: true };
}
