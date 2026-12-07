import { z } from "zod";
import { dockerImageSchema } from "../eggs/definition";
import { parseEggFile } from "../eggs/transfer";
import type { ServerPermission } from "../permissions/server";
import type { PelicanServer, PelicanSnapshot } from "./api";
import { mapPelicanPermissions } from "./permissions";

/**
 * Vorschau eines Imports aus Pelican: Was wird angelegt, was vorhandenen Datensätzen zugeordnet und was
 * verhindert die Übernahme? Reine Funktionen; das Panel liefert den Stand der eigenen Datenbank
 * (PlanContext) und die Entscheidungen des Admins (ImportChoices).
 */

export interface PlanContext {
  users: { id: string; email: string; username: string }[];
  eggs: { id: string; uuid: string; name: string; nestName: string; envNames: string[] }[];
  nodes: {
    id: string;
    name: string;
    fqdn: string;
    allocations: { id: string; ip: string; port: number; serverId: string | null }[];
  }[];
  servers: { uuid: string; shortId: string }[];
}

const cuid = z.string().min(1).max(32);

export const eggChoiceSchema = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("existing"), eggId: cuid }),
  z.object({ mode: z.literal("import") }),
]);
export type EggChoice = z.infer<typeof eggChoiceSchema>;

/** Entscheidungen des Admins; Schlüssel sind die IDs in Pelican (als Text). */
export const importChoicesSchema = z.object({
  nodes: z.record(z.string().regex(/^\d+$/), cuid.nullable()),
  eggs: z.record(z.string().regex(/^\d+$/), eggChoiceSchema.nullable()),
  servers: z.record(z.string().regex(/^\d+$/), z.boolean()),
});
export type ImportChoices = z.infer<typeof importChoicesSchema>;

/** Fehler verhindern die Übernahme eines Servers, Hinweise nicht. */
export type PlanIssue =
  | { code: "node_unmapped" }
  | { code: "node_unknown" }
  | { code: "egg_unmapped" }
  | { code: "egg_export_failed"; detail: string }
  | { code: "owner_missing" }
  | { code: "uuid_taken" }
  | { code: "short_id_taken" }
  | { code: "allocation_missing" }
  | { code: "allocation_invalid"; ip: string; port: number }
  | { code: "allocation_taken"; ip: string; port: number }
  | { code: "image_invalid"; image: string }
  | { code: "limits_invalid" };

export type PlanWarning =
  | { code: "variable_unknown"; env: string }
  | { code: "threads_invalid"; value: string }
  | { code: "subuser_missing"; userId: number }
  | { code: "permission_unknown"; user: string; permissions: string[] }
  | { code: "suspended" };

export interface PlannedUser {
  pelicanId: number;
  email: string;
  /** Benutzername hier; bei vorhandenen Nutzern deren Name */
  username: string;
  existingUserId: string | null;
  hasPasswordHash: boolean;
  pelicanRootAdmin: boolean;
}

export interface PlannedEgg {
  pelicanId: number;
  uuid: string;
  name: string;
  choice: EggChoice | null;
  /** Name des gewählten vorhandenen Eggs */
  targetName: string | null;
  /** Variablen des Ziel-Eggs (vorhanden oder aus dem Export) */
  envNames: string[];
  exportError: string | null;
  usedBy: number;
}

export interface PlannedAllocation {
  ip: string;
  port: number;
  alias: string | null;
  notes: string | null;
  primary: boolean;
  /** Vorhandene, freie Allocation auf der Ziel-Node; null = wird angelegt */
  existingId: string | null;
}

export interface PlannedLimits {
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

export interface PlannedSubuser {
  pelicanUserId: number;
  permissions: ServerPermission[];
}

export interface PlannedServer {
  pelicanId: number;
  uuid: string;
  shortId: string;
  name: string;
  description: string | null;
  externalId: string | null;
  include: boolean;
  pelicanNodeId: number;
  nodeId: string | null;
  pelicanEggId: number;
  ownerPelicanId: number;
  image: string;
  startup: string;
  limits: PlannedLimits;
  allocations: PlannedAllocation[];
  /** Umgebungsname → Wert, nur Variablen, die das Ziel-Egg kennt */
  variables: Record<string, string>;
  subusers: PlannedSubuser[];
  suspended: boolean;
  errors: PlanIssue[];
  warnings: PlanWarning[];
}

export interface ImportPlan {
  users: PlannedUser[];
  eggs: PlannedEgg[];
  servers: PlannedServer[];
  /** Mindestens ein Server ist ausgewählt und keiner der ausgewählten hat Fehler. */
  ready: boolean;
}

const MAX_MIB = 16 * 1024 * 1024;
const THREADS_PATTERN = /^\d+(-\d+)?(,\d+(-\d+)?)*$/;
const IPV4 = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;

function isIp(value: string): boolean {
  return IPV4.test(value) || z.ipv6().safeParse(value).success;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(Math.trunc(value), min), max);
}

/**
 * Benutzernamen hier: klein, 3–32 Zeichen aus a-z, 0-9, _ und -, ohne Punkt (SFTP-Login
 * "<name>.<shortId>"). Kollisionen bekommen eine Nummer angehängt.
 */
export function sanitizeUsername(raw: string, taken: ReadonlySet<string>): string {
  let base = raw
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^[^a-z0-9]+/, "")
    .replace(/-+$/, "")
    .slice(0, 32);
  if (base.length < 3) {
    base = `${base || "user"}-imp`.slice(0, 32);
  }
  if (!taken.has(base)) {
    return base;
  }
  for (let n = 2; ; n += 1) {
    const suffix = `-${n}`;
    const candidate = base.slice(0, 32 - suffix.length) + suffix;
    if (!taken.has(candidate)) {
      return candidate;
    }
  }
}

const BCRYPT_PATTERN = /^\$2[aby]\$\d{2}\$[./A-Za-z0-9]{53}$/;

/**
 * Liest die optionale Liste der Passwort-Hashes aus Pelican, z. B. die Ausgabe von
 * `SELECT email, password FROM users` (Tabulator, Komma, Semikolon oder Leerzeichen getrennt).
 * Nur bcrypt-Hashes werden übernommen; ungültige Zeilen werden gezählt.
 */
export function parsePasswordHashes(text: string): { hashes: Map<string, string>; invalidLines: number } {
  const hashes = new Map<string, string>();
  let invalidLines = 0;
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line === "" || /^email\b/i.test(line) || line.startsWith("+") || line.startsWith("#")) {
      continue;
    }
    const parts = line
      .replace(/^\|/, "")
      .replace(/\|$/, "")
      .split(/[\t,;| ]+/)
      .filter(Boolean);
    const [email, hash] = parts;
    if (parts.length !== 2 || !email?.includes("@") || !hash || !BCRYPT_PATTERN.test(hash)) {
      invalidLines += 1;
      continue;
    }
    hashes.set(email.toLowerCase(), hash);
  }
  return { hashes, invalidLines };
}

/** Variablen eines Eggs aus seinem Export (PLCN/PTDL), null wenn der Export fehlt oder ungültig ist. */
export function exportedEnvNames(exportText: string | null): { envNames: string[] } | { error: string } {
  if (exportText === null) {
    return { error: "missing" };
  }
  const parsed = parseEggFile(exportText);
  if (!parsed.ok) {
    const detail = "detail" in parsed.error ? parsed.error.detail : undefined;
    return { error: detail ? `${parsed.error.code}: ${detail}` : parsed.error.code };
  }
  return { envNames: parsed.egg.variables.map((variable) => variable.envName) };
}

/** Vorschlag für die Entscheidungen: eindeutige Zuordnungen werden vorausgewählt. */
export function defaultChoices(snapshot: PelicanSnapshot, context: PlanContext): ImportChoices {
  const nodes: ImportChoices["nodes"] = {};
  for (const node of snapshot.nodes) {
    const match =
      context.nodes.length === 1
        ? context.nodes[0]
        : context.nodes.find(
            (candidate) =>
              candidate.fqdn.toLowerCase() === node.fqdn.toLowerCase() ||
              candidate.name.toLowerCase() === node.name.toLowerCase(),
          );
    nodes[String(node.id)] = match?.id ?? null;
  }
  const eggs: ImportChoices["eggs"] = {};
  for (const egg of snapshot.eggs) {
    const byUuid = context.eggs.find((candidate) => candidate.uuid === egg.uuid);
    const byName = context.eggs.filter(
      (candidate) => candidate.name.toLowerCase() === egg.name.toLowerCase(),
    );
    const existing = byUuid ?? (byName.length === 1 ? byName[0] : undefined);
    if (existing) {
      eggs[String(egg.id)] = { mode: "existing", eggId: existing.id };
    } else if ("envNames" in exportedEnvNames(egg.exportText)) {
      eggs[String(egg.id)] = { mode: "import" };
    } else {
      eggs[String(egg.id)] = null;
    }
  }
  const takenUuids = new Set(context.servers.map((server) => server.uuid));
  const servers: ImportChoices["servers"] = {};
  for (const server of snapshot.servers) {
    servers[String(server.id)] = !takenUuids.has(server.uuid);
  }
  return { nodes, eggs, servers };
}

function planLimits(server: PelicanServer, warnings: PlanWarning[]): PlannedLimits | null {
  const { limits } = server;
  const { memory, swap, disk, cpu } = limits;
  if (
    !Number.isFinite(memory) ||
    memory < 0 ||
    memory > MAX_MIB ||
    !Number.isFinite(disk) ||
    disk < 0 ||
    disk > MAX_MIB ||
    !Number.isFinite(cpu) ||
    cpu < 0 ||
    cpu > 100_000 ||
    !Number.isFinite(swap)
  ) {
    return null;
  }
  let threads = limits.threads?.trim() || null;
  if (threads !== null && !THREADS_PATTERN.test(threads)) {
    warnings.push({ code: "threads_invalid", value: threads });
    threads = null;
  }
  const features = server.feature_limits;
  return {
    memory: Math.trunc(memory),
    swap: clamp(swap, -1, MAX_MIB),
    disk: Math.trunc(disk),
    io: limits.io === null || limits.io === undefined ? 500 : clamp(limits.io, 10, 1000),
    cpu: Math.trunc(cpu),
    threads,
    oomKiller: limits.oom_killer ?? (limits.oom_disabled === undefined ? true : !limits.oom_disabled),
    databaseLimit: clamp(features?.databases ?? 0, 0, 1000),
    allocationLimit: clamp(features?.allocations ?? 0, 0, 1000),
    backupLimit: clamp(features?.backups ?? 0, 0, 1000),
  };
}

/** Berechnet die Vorschau aus dem gelesenen Stand, der eigenen Datenbank und den Entscheidungen. */
export function buildImportPlan(
  snapshot: PelicanSnapshot,
  context: PlanContext,
  choices: ImportChoices,
  passwordHashes: ReadonlySet<string> = new Set(),
): ImportPlan {
  const ourNodes = new Map(context.nodes.map((node) => [node.id, node]));
  const ourEggs = new Map(context.eggs.map((egg) => [egg.id, egg]));
  const pelicanUsers = new Map(snapshot.users.map((user) => [user.id, user]));
  const takenUuids = new Set(context.servers.map((server) => server.uuid));
  const takenShortIds = new Set(context.servers.map((server) => server.shortId));

  // Eggs
  const usage = new Map<number, number>();
  for (const server of snapshot.servers) {
    if (choices.servers[String(server.id)]) {
      usage.set(server.egg, (usage.get(server.egg) ?? 0) + 1);
    }
  }
  const eggs: PlannedEgg[] = snapshot.eggs.map((egg) => {
    const choice = choices.eggs[String(egg.id)] ?? null;
    const exported = exportedEnvNames(egg.exportText);
    const exportError = "error" in exported ? (egg.exportError ?? exported.error) : null;
    let envNames: string[] = [];
    let targetName: string | null = null;
    let effective: EggChoice | null = choice;
    if (choice?.mode === "existing") {
      const target = ourEggs.get(choice.eggId);
      if (target) {
        envNames = target.envNames;
        targetName = `${target.nestName} / ${target.name}`;
      } else {
        effective = null;
      }
    } else if (choice?.mode === "import") {
      if ("envNames" in exported) {
        envNames = exported.envNames;
      } else {
        effective = null;
      }
    }
    return {
      pelicanId: egg.id,
      uuid: egg.uuid,
      name: egg.name,
      choice: effective,
      targetName,
      envNames,
      exportError,
      usedBy: usage.get(egg.id) ?? 0,
    };
  });
  const plannedEggs = new Map(eggs.map((egg) => [egg.pelicanId, egg]));

  // Server
  const servers: PlannedServer[] = snapshot.servers.map((server) => {
    const include = choices.servers[String(server.id)] ?? false;
    const errors: PlanIssue[] = [];
    const warnings: PlanWarning[] = [];
    const nodeChoice = choices.nodes[String(server.node)] ?? null;
    const node = nodeChoice ? ourNodes.get(nodeChoice) : undefined;
    if (!nodeChoice) {
      errors.push({ code: "node_unmapped" });
    } else if (!node) {
      errors.push({ code: "node_unknown" });
    }
    const egg = plannedEggs.get(server.egg);
    if (!egg?.choice) {
      errors.push(
        egg?.exportError && choices.eggs[String(server.egg)]?.mode === "import"
          ? { code: "egg_export_failed", detail: egg.exportError }
          : { code: "egg_unmapped" },
      );
    }
    if (!pelicanUsers.has(server.user)) {
      errors.push({ code: "owner_missing" });
    }
    if (takenUuids.has(server.uuid)) {
      errors.push({ code: "uuid_taken" });
    }
    const shortId = server.uuid.slice(0, 8).toLowerCase();
    if (!takenUuids.has(server.uuid) && takenShortIds.has(shortId)) {
      errors.push({ code: "short_id_taken" });
    }
    if (!dockerImageSchema.safeParse(server.container.image).success) {
      errors.push({ code: "image_invalid", image: server.container.image });
    }
    const limits = planLimits(server, warnings);
    if (!limits) {
      errors.push({ code: "limits_invalid" });
    }
    if (server.suspended) {
      warnings.push({ code: "suspended" });
    }

    // Allocations: die Haupt-Allocation zuerst
    const pelicanAllocations = (server.relationships?.allocations?.data ?? []).map(
      (entry) => entry.attributes,
    );
    pelicanAllocations.sort(
      (a, b) => Number(b.id === server.allocation) - Number(a.id === server.allocation),
    );
    const allocations: PlannedAllocation[] = [];
    for (const allocation of pelicanAllocations) {
      if (!isIp(allocation.ip)) {
        errors.push({ code: "allocation_invalid", ip: allocation.ip, port: allocation.port });
        continue;
      }
      const existing = node?.allocations.find(
        (candidate) => candidate.ip === allocation.ip && candidate.port === allocation.port,
      );
      if (existing && existing.serverId !== null) {
        errors.push({ code: "allocation_taken", ip: allocation.ip, port: allocation.port });
      }
      allocations.push({
        ip: allocation.ip,
        port: allocation.port,
        alias: allocation.alias,
        notes: allocation.notes,
        primary: allocation.id === server.allocation,
        existingId: existing?.serverId === null ? existing.id : null,
      });
    }
    if (allocations.length === 0 || !allocations[0]?.primary) {
      if (!errors.some((issue) => issue.code === "allocation_invalid")) {
        errors.push({ code: "allocation_missing" });
      }
    }

    // Variablen über den Umgebungsnamen
    const variables: Record<string, string> = {};
    const known = new Set(egg?.envNames ?? []);
    for (const entry of server.relationships?.variables?.data ?? []) {
      const variable = entry.attributes;
      const value = variable.server_value ?? variable.default_value ?? "";
      if (known.has(variable.env_variable)) {
        variables[variable.env_variable] = value;
      } else if (egg?.choice) {
        warnings.push({ code: "variable_unknown", env: variable.env_variable });
      }
    }

    const subusers: PlannedSubuser[] = [];
    for (const entry of server.relationships?.subusers?.data ?? []) {
      const subuser = entry.attributes;
      const user = pelicanUsers.get(subuser.user_id);
      if (!user) {
        warnings.push({ code: "subuser_missing", userId: subuser.user_id });
        continue;
      }
      if (subuser.user_id === server.user) {
        continue;
      }
      const mapped = mapPelicanPermissions(subuser.permissions);
      if (mapped.unknown.length > 0) {
        warnings.push({ code: "permission_unknown", user: user.username, permissions: mapped.unknown });
      }
      subusers.push({ pelicanUserId: subuser.user_id, permissions: mapped.permissions });
    }

    return {
      pelicanId: server.id,
      uuid: server.uuid.toLowerCase(),
      shortId,
      name: server.name.trim().slice(0, 191) || shortId,
      description: server.description,
      externalId: server.external_id ? server.external_id.slice(0, 191) : null,
      include,
      pelicanNodeId: server.node,
      nodeId: node?.id ?? null,
      pelicanEggId: server.egg,
      ownerPelicanId: server.user,
      image: server.container.image,
      startup: server.container.startup_command,
      limits: limits ?? {
        memory: 0,
        swap: 0,
        disk: 0,
        io: 500,
        cpu: 0,
        threads: null,
        oomKiller: true,
        databaseLimit: 0,
        allocationLimit: 0,
        backupLimit: 0,
      },
      allocations,
      variables,
      subusers,
      suspended: server.suspended,
      errors,
      warnings,
    };
  });

  // Nutzer: nur die, die ein ausgewählter Server braucht (Owner und Sub-User)
  const needed = new Set<number>();
  for (const server of servers.filter((entry) => entry.include)) {
    needed.add(server.ownerPelicanId);
    server.subusers.forEach((subuser) => needed.add(subuser.pelicanUserId));
  }
  const byEmail = new Map(context.users.map((user) => [user.email.toLowerCase(), user]));
  const takenNames = new Set(context.users.map((user) => user.username));
  const users: PlannedUser[] = [];
  for (const user of snapshot.users) {
    if (!needed.has(user.id)) {
      continue;
    }
    const email = user.email.trim().toLowerCase();
    const existing = byEmail.get(email);
    if (existing) {
      users.push({
        pelicanId: user.id,
        email,
        username: existing.username,
        existingUserId: existing.id,
        hasPasswordHash: false,
        pelicanRootAdmin: user.root_admin,
      });
      continue;
    }
    const username = sanitizeUsername(user.username, takenNames);
    takenNames.add(username);
    users.push({
      pelicanId: user.id,
      email,
      username,
      existingUserId: null,
      hasPasswordHash: passwordHashes.has(email),
      pelicanRootAdmin: user.root_admin,
    });
  }

  const included = servers.filter((server) => server.include);
  return {
    users,
    eggs,
    servers,
    ready: included.length > 0 && included.every((server) => server.errors.length === 0),
  };
}
