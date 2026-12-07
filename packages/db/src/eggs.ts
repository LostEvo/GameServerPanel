import type { EggDefinition, EggVariableDefinition } from "@gsp/shared";
import type { Prisma } from "./generated/prisma/client";

type Tx = Prisma.TransactionClient;

export type EggWithVariables = Prisma.EggGetPayload<{ include: { variables: true } }>;

function stringList(value: Prisma.JsonValue): string[] {
  return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : [];
}

function jsonObject(value: Prisma.JsonValue): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? { ...value } : {};
}

function stringRecord(value: Prisma.JsonValue): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [key, entry] of Object.entries(jsonObject(value))) {
    if (typeof entry === "string") {
      result[key] = entry;
    }
  }
  return result;
}

/** Egg aus der Datenbank im internen Format (für Export und Formulare). Variablen nach sort. */
export function eggToDefinition(egg: EggWithVariables): EggDefinition & { uuid: string } {
  return {
    uuid: egg.uuid,
    name: egg.name,
    author: egg.author,
    description: egg.description ?? "",
    features: stringList(egg.features),
    dockerImages: stringRecord(egg.dockerImages),
    fileDenylist: stringList(egg.fileDenylist),
    startup: egg.startup,
    stopCommand: egg.stopCommand,
    configFiles: jsonObject(egg.configFiles),
    startupDetection: jsonObject(egg.startupDetection),
    configLogs: jsonObject(egg.configLogs),
    installScript: egg.installScript,
    installContainer: egg.installContainer,
    installEntrypoint: egg.installEntrypoint,
    forceOutgoingIp: egg.forceOutgoingIp,
    updateUrl: egg.updateUrl,
    variables: [...egg.variables]
      .sort((a, b) => a.sort - b.sort || a.envName.localeCompare(b.envName))
      .map((variable) => ({
        name: variable.name,
        description: variable.description ?? "",
        envName: variable.envName,
        defaultValue: variable.defaultValue,
        userViewable: variable.userViewable,
        userEditable: variable.userEditable,
        rules: variable.rules,
        sort: variable.sort,
      })),
  };
}

function eggColumns(definition: EggDefinition) {
  return {
    name: definition.name,
    author: definition.author,
    description: definition.description === "" ? null : definition.description,
    features: definition.features,
    dockerImages: definition.dockerImages,
    fileDenylist: definition.fileDenylist,
    startup: definition.startup,
    stopCommand: definition.stopCommand,
    configFiles: definition.configFiles as Prisma.InputJsonObject,
    startupDetection: definition.startupDetection as Prisma.InputJsonObject,
    configLogs: definition.configLogs as Prisma.InputJsonObject,
    installScript: definition.installScript,
    installContainer: definition.installContainer,
    installEntrypoint: definition.installEntrypoint,
    forceOutgoingIp: definition.forceOutgoingIp,
    updateUrl: definition.updateUrl,
  };
}

function variableColumns(variable: EggVariableDefinition) {
  return {
    name: variable.name,
    description: variable.description === "" ? null : variable.description,
    envName: variable.envName,
    defaultValue: variable.defaultValue,
    userViewable: variable.userViewable,
    userEditable: variable.userEditable,
    rules: variable.rules,
    sort: variable.sort,
  };
}

export interface VariableSyncResult {
  created: string[];
  updated: string[];
  removed: string[];
}

/**
 * Gleicht die Variablen eines Eggs mit der Definition ab, Zuordnung über envName (ohne Groß/Klein).
 * Bestehende Variablen behalten ihre ID und damit die Werte der Server; entfernte Variablen
 * löschen die Serverwerte mit (Cascade).
 */
export async function syncEggVariables(
  tx: Tx,
  eggId: string,
  variables: readonly EggVariableDefinition[],
): Promise<VariableSyncResult> {
  const existing = await tx.eggVariable.findMany({ where: { eggId }, select: { id: true, envName: true } });
  const byName = new Map(existing.map((variable) => [variable.envName.toUpperCase(), variable]));
  const wanted = new Set(variables.map((variable) => variable.envName.toUpperCase()));
  const result: VariableSyncResult = { created: [], updated: [], removed: [] };

  const obsolete = existing.filter((variable) => !wanted.has(variable.envName.toUpperCase()));
  if (obsolete.length > 0) {
    await tx.eggVariable.deleteMany({ where: { id: { in: obsolete.map((variable) => variable.id) } } });
    result.removed.push(...obsolete.map((variable) => variable.envName));
  }
  for (const variable of variables) {
    const match = byName.get(variable.envName.toUpperCase());
    if (match) {
      await tx.eggVariable.update({ where: { id: match.id }, data: variableColumns(variable) });
      result.updated.push(variable.envName);
    } else {
      await tx.eggVariable.create({ data: { eggId, ...variableColumns(variable) } });
      result.created.push(variable.envName);
    }
  }
  return result;
}

/** Legt ein Egg mit Variablen an. Die UUID muss frei sein. */
export async function createEggFromDefinition(
  tx: Tx,
  input: { nestId: string; uuid: string; definition: EggDefinition },
): Promise<{ id: string }> {
  const egg = await tx.egg.create({
    data: { uuid: input.uuid, nestId: input.nestId, ...eggColumns(input.definition) },
    select: { id: true },
  });
  if (input.definition.variables.length > 0) {
    await tx.eggVariable.createMany({
      data: input.definition.variables.map((variable) => ({ eggId: egg.id, ...variableColumns(variable) })),
    });
  }
  return egg;
}

/** Überschreibt ein bestehendes Egg (UUID und Nest bleiben) und gleicht die Variablen ab. */
export async function updateEggFromDefinition(
  tx: Tx,
  eggId: string,
  definition: EggDefinition,
): Promise<VariableSyncResult> {
  await tx.egg.update({ where: { id: eggId }, data: eggColumns(definition) });
  return syncEggVariables(tx, eggId, definition.variables);
}
