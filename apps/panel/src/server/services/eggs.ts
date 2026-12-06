import "server-only";
import { randomUUID } from "node:crypto";
import {
  createEggFromDefinition,
  eggToDefinition,
  Prisma,
  updateEggFromDefinition,
  type EggWithVariables,
} from "@gsp/db";
import {
  eggDefinitionSchema,
  eggExportFilename,
  parseEggFile,
  toPelicanEgg,
  toPterodactylEgg,
  type EggDefinition,
  type EggFileFormat,
  type EggImportError,
  type EggVariableDefinition,
} from "@gsp/shared";
import { logActivity } from "../activity";
import type { CurrentSession } from "../auth/session";
import { db } from "../db";
import { getRequestMeta } from "../request";

function isUniqueViolation(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002";
}

// ───────────────────────────── Nests ─────────────────────────────

export async function listNestsWithEggs() {
  return db().nest.findMany({
    orderBy: { name: "asc" },
    include: {
      eggs: {
        orderBy: { name: "asc" },
        select: {
          id: true,
          name: true,
          description: true,
          author: true,
          updatedAt: true,
          _count: { select: { servers: true, variables: true } },
        },
      },
    },
  });
}

export async function listNestOptions() {
  return db().nest.findMany({ orderBy: { name: "asc" }, select: { id: true, name: true } });
}

export interface NestInput {
  id: string | null;
  name: string;
  description: string | null;
  author: string;
}

export async function saveNest(
  actor: CurrentSession,
  input: NestInput,
): Promise<{ status: "ok"; id: string } | { status: "error"; error: "name_taken" | "not_found" }> {
  const clash = await db().nest.findUnique({ where: { name: input.name }, select: { id: true } });
  if (clash && clash.id !== input.id) {
    return { status: "error", error: "name_taken" };
  }
  const meta = await getRequestMeta();
  const data = { name: input.name, description: input.description, author: input.author };
  if (input.id) {
    const updated = await db().nest.updateMany({ where: { id: input.id }, data });
    if (updated.count === 0) {
      return { status: "error", error: "not_found" };
    }
    await logActivity({
      event: "admin:nest.updated",
      actorId: actor.user.id,
      ip: meta.ip,
      properties: { nestId: input.id, name: input.name },
    });
    return { status: "ok", id: input.id };
  }
  const nest = await db().nest.create({ data: { uuid: randomUUID(), ...data } });
  await logActivity({
    event: "admin:nest.created",
    actorId: actor.user.id,
    ip: meta.ip,
    properties: { nestId: nest.id, name: nest.name },
  });
  return { status: "ok", id: nest.id };
}

/** Nests mit Eggs lassen sich nicht löschen. */
export async function deleteNest(
  actor: CurrentSession,
  id: string,
): Promise<{ status: "ok" } | { status: "error"; error: "not_found" | "has_eggs" }> {
  const nest = await db().nest.findUnique({ where: { id }, include: { _count: { select: { eggs: true } } } });
  if (!nest) {
    return { status: "error", error: "not_found" };
  }
  if (nest._count.eggs > 0) {
    return { status: "error", error: "has_eggs" };
  }
  await db().nest.delete({ where: { id } });
  const meta = await getRequestMeta();
  await logActivity({
    event: "admin:nest.deleted",
    actorId: actor.user.id,
    ip: meta.ip,
    properties: { nestId: id, name: nest.name },
  });
  return { status: "ok" };
}

// ───────────────────────────── Eggs ─────────────────────────────

export async function getEgg(id: string) {
  return db().egg.findUnique({
    where: { id },
    include: {
      nest: { select: { id: true, name: true } },
      variables: { orderBy: [{ sort: "asc" }, { envName: "asc" }] },
      _count: { select: { servers: true, plans: true } },
    },
  });
}

export type EggDetail = NonNullable<Awaited<ReturnType<typeof getEgg>>>;

async function loadDefinition(id: string): Promise<(EggDefinition & { uuid: string }) | null> {
  const egg: EggWithVariables | null = await db().egg.findUnique({
    where: { id },
    include: { variables: true },
  });
  return egg ? eggToDefinition(egg) : null;
}

export type EggImportFailure =
  | EggImportError
  | { code: "nest_not_found" }
  | { code: "egg_not_found" }
  | { code: "name_taken"; detail: string }
  | { code: "uuid_taken"; detail: string };

export type EggImportOutcome =
  | {
      ok: true;
      eggId: string;
      created: boolean;
      format: EggFileFormat;
      variables: { created: number; updated: number; removed: number };
    }
  | { ok: false; error: EggImportFailure };

/**
 * Importiert eine Egg-Datei: als neues Egg in einen Nest oder als Aktualisierung eines bestehenden Eggs
 * (Variablen werden über den Umgebungsnamen zugeordnet, Serverwerte bleiben erhalten).
 */
export async function importEgg(
  actor: CurrentSession,
  input: { text: string; nestId: string; targetEggId: string | null },
): Promise<EggImportOutcome> {
  const parsed = parseEggFile(input.text);
  if (!parsed.ok) {
    return { ok: false, error: parsed.error };
  }
  const definition = parsed.egg;
  const meta = await getRequestMeta();

  if (input.targetEggId) {
    const target = await db().egg.findUnique({
      where: { id: input.targetEggId },
      select: { id: true, nestId: true, uuid: true },
    });
    if (!target) {
      return { ok: false, error: { code: "egg_not_found" } };
    }
    const clash = await db().egg.findFirst({
      where: { nestId: target.nestId, name: definition.name, NOT: { id: target.id } },
      select: { id: true },
    });
    if (clash) {
      return { ok: false, error: { code: "name_taken", detail: definition.name } };
    }
    const sync = await db().$transaction((tx) => updateEggFromDefinition(tx, target.id, definition));
    await logActivity({
      event: "admin:egg.updated",
      actorId: actor.user.id,
      ip: meta.ip,
      properties: {
        eggId: target.id,
        name: definition.name,
        source: "import",
        format: parsed.format,
        variablesCreated: sync.created,
        variablesRemoved: sync.removed,
      },
    });
    return {
      ok: true,
      eggId: target.id,
      created: false,
      format: parsed.format,
      variables: { created: sync.created.length, updated: sync.updated.length, removed: sync.removed.length },
    };
  }

  const nest = await db().nest.findUnique({ where: { id: input.nestId }, select: { id: true } });
  if (!nest) {
    return { ok: false, error: { code: "nest_not_found" } };
  }
  if (definition.uuid) {
    const existing = await db().egg.findUnique({ where: { uuid: definition.uuid }, select: { name: true } });
    if (existing) {
      return { ok: false, error: { code: "uuid_taken", detail: existing.name } };
    }
  }
  const nameClash = await db().egg.findFirst({
    where: { nestId: nest.id, name: definition.name },
    select: { id: true },
  });
  if (nameClash) {
    return { ok: false, error: { code: "name_taken", detail: definition.name } };
  }
  let egg: { id: string };
  try {
    egg = await db().$transaction((tx) =>
      createEggFromDefinition(tx, { nestId: nest.id, uuid: definition.uuid ?? randomUUID(), definition }),
    );
  } catch (error) {
    if (isUniqueViolation(error)) {
      return { ok: false, error: { code: "name_taken", detail: definition.name } };
    }
    throw error;
  }
  await logActivity({
    event: "admin:egg.created",
    actorId: actor.user.id,
    ip: meta.ip,
    properties: { eggId: egg.id, name: definition.name, source: "import", format: parsed.format },
  });
  return {
    ok: true,
    eggId: egg.id,
    created: true,
    format: parsed.format,
    variables: { created: definition.variables.length, updated: 0, removed: 0 },
  };
}

export interface NewEggInput {
  nestId: string;
  name: string;
  author: string;
  description: string;
  dockerImage: string;
  startup: string;
  stopCommand: string;
}

/** Leeres Egg mit einem Image; Installation und Variablen folgen im Editor. */
export async function createEgg(
  actor: CurrentSession,
  input: NewEggInput,
): Promise<{ status: "ok"; id: string } | { status: "error"; error: "nest_not_found" | "name_taken" }> {
  const nest = await db().nest.findUnique({ where: { id: input.nestId }, select: { id: true } });
  if (!nest) {
    return { status: "error", error: "nest_not_found" };
  }
  const definition = eggDefinitionSchema.parse({
    uuid: null,
    name: input.name,
    author: input.author,
    description: input.description,
    features: [],
    dockerImages: { Standard: input.dockerImage },
    fileDenylist: [],
    startup: input.startup,
    stopCommand: input.stopCommand,
    configFiles: {},
    startupDetection: {},
    configLogs: {},
    installScript: "#!/bin/bash\n",
    installContainer: "ghcr.io/parkervcp/installers:debian",
    installEntrypoint: "bash",
    forceOutgoingIp: false,
    updateUrl: null,
    variables: [],
  } satisfies EggDefinition);
  let egg: { id: string };
  try {
    egg = await db().$transaction((tx) =>
      createEggFromDefinition(tx, { nestId: nest.id, uuid: randomUUID(), definition }),
    );
  } catch (error) {
    if (isUniqueViolation(error)) {
      return { status: "error", error: "name_taken" };
    }
    throw error;
  }
  const meta = await getRequestMeta();
  await logActivity({
    event: "admin:egg.created",
    actorId: actor.user.id,
    ip: meta.ip,
    properties: { eggId: egg.id, name: definition.name, source: "editor" },
  });
  return { status: "ok", id: egg.id };
}

/** Felder, die die Editor-Tabs ändern; Variablen haben eigene Funktionen. */
export type EggPatch = Partial<Omit<EggDefinition, "uuid" | "variables">>;

/**
 * Übernimmt Änderungen eines Editor-Tabs. Das Ergebnis wird als Ganzes gegen das Egg-Schema geprüft,
 * damit kein Tab ein ungültiges Egg speichern kann.
 */
export async function updateEgg(
  actor: CurrentSession,
  id: string,
  patch: EggPatch,
  options: { nestId?: string; section: string },
): Promise<{ status: "ok" } | { status: "error"; error: "not_found" | "name_taken" | "nest_not_found" }> {
  const current = await db().egg.findUnique({ where: { id }, select: { nestId: true, name: true } });
  if (!current) {
    return { status: "error", error: "not_found" };
  }
  const nestId = options.nestId ?? current.nestId;
  if (nestId !== current.nestId) {
    const nest = await db().nest.findUnique({ where: { id: nestId }, select: { id: true } });
    if (!nest) {
      return { status: "error", error: "nest_not_found" };
    }
  }
  const name = patch.name ?? current.name;
  const clash = await db().egg.findFirst({ where: { nestId, name, NOT: { id } }, select: { id: true } });
  if (clash) {
    return { status: "error", error: "name_taken" };
  }
  const data: Prisma.EggUpdateInput = {};
  if (patch.name !== undefined) data.name = patch.name;
  if (patch.author !== undefined) data.author = patch.author;
  if (patch.description !== undefined) data.description = patch.description === "" ? null : patch.description;
  if (patch.features !== undefined) data.features = patch.features;
  if (patch.dockerImages !== undefined) data.dockerImages = patch.dockerImages;
  if (patch.fileDenylist !== undefined) data.fileDenylist = patch.fileDenylist;
  if (patch.startup !== undefined) data.startup = patch.startup;
  if (patch.stopCommand !== undefined) data.stopCommand = patch.stopCommand;
  if (patch.configFiles !== undefined) data.configFiles = patch.configFiles as Prisma.InputJsonObject;
  if (patch.startupDetection !== undefined) {
    data.startupDetection = patch.startupDetection as Prisma.InputJsonObject;
  }
  if (patch.configLogs !== undefined) data.configLogs = patch.configLogs as Prisma.InputJsonObject;
  if (patch.installScript !== undefined) data.installScript = patch.installScript.replace(/\r\n?/g, "\n");
  if (patch.installContainer !== undefined) data.installContainer = patch.installContainer;
  if (patch.installEntrypoint !== undefined) data.installEntrypoint = patch.installEntrypoint;
  if (patch.forceOutgoingIp !== undefined) data.forceOutgoingIp = patch.forceOutgoingIp;
  if (patch.updateUrl !== undefined) data.updateUrl = patch.updateUrl;
  if (nestId !== current.nestId) data.nest = { connect: { id: nestId } };
  try {
    await db().egg.update({ where: { id }, data });
  } catch (error) {
    if (isUniqueViolation(error)) {
      return { status: "error", error: "name_taken" };
    }
    throw error;
  }
  const meta = await getRequestMeta();
  await logActivity({
    event: "admin:egg.updated",
    actorId: actor.user.id,
    ip: meta.ip,
    properties: { eggId: id, name, source: "editor", section: options.section },
  });
  return { status: "ok" };
}

/** Eggs mit Servern oder Tarifen lassen sich nicht löschen. */
export async function deleteEgg(
  actor: CurrentSession,
  id: string,
): Promise<
  { status: "ok"; nestId: string } | { status: "error"; error: "not_found" | "has_servers" | "has_plans" }
> {
  const egg = await db().egg.findUnique({
    where: { id },
    select: { name: true, nestId: true, _count: { select: { servers: true, plans: true } } },
  });
  if (!egg) {
    return { status: "error", error: "not_found" };
  }
  if (egg._count.servers > 0) {
    return { status: "error", error: "has_servers" };
  }
  if (egg._count.plans > 0) {
    return { status: "error", error: "has_plans" };
  }
  await db().egg.delete({ where: { id } });
  const meta = await getRequestMeta();
  await logActivity({
    event: "admin:egg.deleted",
    actorId: actor.user.id,
    ip: meta.ip,
    properties: { eggId: id, name: egg.name },
  });
  return { status: "ok", nestId: egg.nestId };
}

export type EggExportFormat = "pterodactyl" | "pelican";

export async function exportEgg(
  id: string,
  format: EggExportFormat,
  now: Date,
): Promise<{ filename: string; content: string } | null> {
  const definition = await loadDefinition(id);
  if (!definition) {
    return null;
  }
  const file = format === "pelican" ? toPelicanEgg(definition, now) : toPterodactylEgg(definition, now);
  return { filename: eggExportFilename(definition.name), content: `${JSON.stringify(file, null, 4)}\n` };
}

// ───────────────────────────── Variablen ─────────────────────────────

export async function saveEggVariable(
  actor: CurrentSession,
  eggId: string,
  variableId: string | null,
  variable: Omit<EggVariableDefinition, "sort"> & { sort: number | null },
): Promise<{ status: "ok" } | { status: "error"; error: "not_found" | "env_taken" }> {
  const egg = await db().egg.findUnique({
    where: { id: eggId },
    select: { id: true, name: true, variables: { select: { id: true, envName: true, sort: true } } },
  });
  if (!egg || (variableId && !egg.variables.some((entry) => entry.id === variableId))) {
    return { status: "error", error: "not_found" };
  }
  const upper = variable.envName.toUpperCase();
  if (egg.variables.some((entry) => entry.id !== variableId && entry.envName.toUpperCase() === upper)) {
    return { status: "error", error: "env_taken" };
  }
  const sort = variable.sort ?? Math.max(0, ...egg.variables.map((entry) => entry.sort)) + 1;
  const data = {
    name: variable.name,
    description: variable.description === "" ? null : variable.description,
    envName: variable.envName,
    defaultValue: variable.defaultValue,
    userViewable: variable.userViewable,
    userEditable: variable.userEditable,
    rules: variable.rules,
    sort,
  };
  try {
    if (variableId) {
      await db().eggVariable.update({ where: { id: variableId }, data });
    } else {
      await db().eggVariable.create({ data: { eggId, ...data } });
    }
  } catch (error) {
    if (isUniqueViolation(error)) {
      return { status: "error", error: "env_taken" };
    }
    throw error;
  }
  const meta = await getRequestMeta();
  await logActivity({
    event: "admin:egg.updated",
    actorId: actor.user.id,
    ip: meta.ip,
    properties: {
      eggId,
      name: egg.name,
      source: "editor",
      section: "variables",
      variable: variable.envName,
      action: variableId ? "updated" : "created",
    },
  });
  return { status: "ok" };
}

/** Löscht eine Variable samt aller Serverwerte. */
export async function deleteEggVariable(
  actor: CurrentSession,
  eggId: string,
  variableId: string,
): Promise<{ status: "ok" } | { status: "error"; error: "not_found" }> {
  const variable = await db().eggVariable.findFirst({
    where: { id: variableId, eggId },
    select: { envName: true, egg: { select: { name: true } } },
  });
  if (!variable) {
    return { status: "error", error: "not_found" };
  }
  await db().eggVariable.delete({ where: { id: variableId } });
  const meta = await getRequestMeta();
  await logActivity({
    event: "admin:egg.updated",
    actorId: actor.user.id,
    ip: meta.ip,
    properties: {
      eggId,
      name: variable.egg.name,
      source: "editor",
      section: "variables",
      variable: variable.envName,
      action: "deleted",
    },
  });
  return { status: "ok" };
}
