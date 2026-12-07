import { z } from "zod";
import { eggDefinitionSchema, isReservedEnvName, type EggDefinition } from "./definition";

/** Größte Egg-Datei, die importiert wird. */
export const EGG_FILE_MAX_BYTES = 1024 * 1024;

export type EggFileFormat = "PTDL_v1" | "PTDL_v2" | "PLCN";

export type EggImportError =
  | { code: "too_large" }
  | { code: "invalid_json" }
  | { code: "unknown_format"; detail: string }
  | { code: "invalid"; detail: string }
  | { code: "reserved_env"; detail: string };

export type EggImportResult =
  { ok: true; egg: EggDefinition; format: EggFileFormat } | { ok: false; error: EggImportError };

/** Werte in config.* sind bei Pterodactyl JSON-Text, bei Pelican Objekte. */
const configValue = z
  .union([z.string(), z.record(z.string(), z.unknown()), z.array(z.unknown()), z.null()])
  .optional();

const flag = z.union([z.boolean(), z.number(), z.string()]).nullish();

const fileVariableSchema = z.looseObject({
  name: z.string(),
  description: z.string().nullish(),
  env_variable: z.string(),
  default_value: z.union([z.string(), z.number(), z.boolean()]).nullish(),
  user_viewable: flag,
  user_editable: flag,
  rules: z.union([z.string(), z.array(z.string())]).nullish(),
  sort: z.number().int().nullish(),
});

const eggFileSchema = z.looseObject({
  meta: z.looseObject({ version: z.string(), update_url: z.string().nullish() }),
  uuid: z.string().nullish(),
  name: z.string(),
  author: z.string().nullish(),
  description: z.string().nullish(),
  features: z.array(z.string()).nullish(),
  docker_images: z.record(z.string(), z.string()).nullish(),
  images: z.array(z.string()).nullish(),
  file_denylist: z.array(z.string()).nullish(),
  startup: z.string().nullish(),
  startup_commands: z.record(z.string(), z.string()).nullish(),
  force_outgoing_ip: z.boolean().nullish(),
  config: z
    .looseObject({ files: configValue, startup: configValue, logs: configValue, stop: z.string().nullish() })
    .nullish(),
  scripts: z
    .looseObject({
      installation: z
        .looseObject({
          script: z.string().nullish(),
          container: z.string().nullish(),
          entrypoint: z.string().nullish(),
        })
        .nullish(),
    })
    .nullish(),
  variables: z.array(fileVariableSchema).nullish(),
});

function toFlag(value: z.infer<typeof flag>, fallback: boolean): boolean {
  if (value === null || value === undefined) {
    return fallback;
  }
  if (typeof value === "string") {
    return value === "1" || value.toLowerCase() === "true";
  }
  return Boolean(value);
}

class ConfigError extends Error {}

/** config.files/startup/logs als Objekt; leere Werte werden zu {}. */
function configObject(value: z.infer<typeof configValue>, field: string): Record<string, unknown> {
  if (value === null || value === undefined) {
    return {};
  }
  if (Array.isArray(value)) {
    if (value.length === 0) {
      return {};
    }
    throw new ConfigError(`config.${field}`);
  }
  if (typeof value === "object") {
    return value;
  }
  if (value.trim() === "") {
    return {};
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    throw new ConfigError(`config.${field}`);
  }
  return configObject(parsed as z.infer<typeof configValue>, field);
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Windows-Zeilenenden würden das Install-Skript in bash brechen. */
function normalizeNewlines(value: string): string {
  return value.replace(/\r\n?/g, "\n");
}

function issuePath(error: z.ZodError): string {
  const issue = error.issues[0];
  if (!issue) {
    return "";
  }
  return issue.path.length > 0 ? issue.path.join(".") : "(root)";
}

/**
 * Liest eine Egg-Datei aus Pterodactyl (PTDL_v1, PTDL_v2) oder Pelican (PLCN_v1 bis v3) und
 * prüft das Ergebnis gegen das interne Schema.
 */
export function parseEggFile(text: string): EggImportResult {
  if (new TextEncoder().encode(text).length > EGG_FILE_MAX_BYTES) {
    return { ok: false, error: { code: "too_large" } };
  }
  let json: unknown;
  try {
    json = JSON.parse(text.replace(/^\uFEFF/, ""));
  } catch {
    return { ok: false, error: { code: "invalid_json" } };
  }
  const file = eggFileSchema.safeParse(json);
  if (!file.success) {
    const hasMeta = typeof json === "object" && json !== null && "meta" in json;
    return hasMeta
      ? { ok: false, error: { code: "invalid", detail: issuePath(file.error) } }
      : { ok: false, error: { code: "unknown_format", detail: "meta.version" } };
  }
  const data = file.data;
  const version = data.meta.version;
  let format: EggFileFormat;
  if (version === "PTDL_v1" || version === "PTDL_v2") {
    format = version;
  } else if (/^PLCN_v\d+$/.test(version)) {
    format = "PLCN";
  } else {
    return { ok: false, error: { code: "unknown_format", detail: version } };
  }

  const reserved = (data.variables ?? []).find((variable) => isReservedEnvName(variable.env_variable.trim()));
  if (reserved) {
    return { ok: false, error: { code: "reserved_env", detail: reserved.env_variable } };
  }

  const dockerImages: Record<string, string> = { ...(data.docker_images ?? {}) };
  for (const image of data.images ?? []) {
    dockerImages[image] = image;
  }
  const startupCommands = Object.values(data.startup_commands ?? {});
  const installation = data.scripts?.installation;

  let configFiles: Record<string, unknown>;
  let startupDetection: Record<string, unknown>;
  let configLogs: Record<string, unknown>;
  try {
    configFiles = configObject(data.config?.files, "files");
    startupDetection = configObject(data.config?.startup, "startup");
    configLogs = configObject(data.config?.logs, "logs");
  } catch (error) {
    if (error instanceof ConfigError) {
      return { ok: false, error: { code: "invalid", detail: error.message } };
    }
    throw error;
  }

  const candidate = {
    uuid: data.uuid && UUID_PATTERN.test(data.uuid) ? data.uuid.toLowerCase() : null,
    name: data.name,
    author: data.author?.trim() || "unknown@unknown",
    description: data.description ?? "",
    features: data.features ?? [],
    dockerImages,
    fileDenylist: data.file_denylist ?? [],
    startup: data.startup ?? startupCommands[0] ?? "",
    stopCommand: data.config?.stop ?? "",
    configFiles,
    startupDetection,
    configLogs,
    installScript: normalizeNewlines(installation?.script ?? ""),
    installContainer: installation?.container ?? "ghcr.io/parkervcp/installers:debian",
    installEntrypoint: installation?.entrypoint ?? "bash",
    forceOutgoingIp: data.force_outgoing_ip ?? false,
    updateUrl: data.meta.update_url ?? null,
    variables: (data.variables ?? []).map((variable, index) => ({
      name: variable.name,
      description: variable.description ?? "",
      envName: variable.env_variable.trim(),
      defaultValue:
        variable.default_value === null || variable.default_value === undefined
          ? ""
          : String(variable.default_value),
      userViewable: toFlag(variable.user_viewable, true),
      userEditable: toFlag(variable.user_editable, true),
      rules: Array.isArray(variable.rules) ? variable.rules.join("|") : (variable.rules ?? ""),
      sort: variable.sort ?? index + 1,
    })),
  };
  const egg = eggDefinitionSchema.safeParse(candidate);
  if (!egg.success) {
    return { ok: false, error: { code: "invalid", detail: issuePath(egg.error) } };
  }
  return { ok: true, egg: egg.data, format };
}

const EXPORT_COMMENT = "Exportiert aus GameServerPanel – kompatibel mit Pterodactyl und Pelican";

/** Export im Pterodactyl-Format PTDL_v2 (config.* als JSON-Text, Regeln als Text). */
export function toPterodactylEgg(egg: EggDefinition, exportedAt: Date): Record<string, unknown> {
  return {
    _comment: EXPORT_COMMENT,
    meta: { version: "PTDL_v2", update_url: egg.updateUrl },
    exported_at: exportedAt.toISOString(),
    name: egg.name,
    author: egg.author,
    description: egg.description,
    features: egg.features,
    docker_images: egg.dockerImages,
    file_denylist: egg.fileDenylist,
    startup: egg.startup,
    config: {
      files: JSON.stringify(egg.configFiles),
      startup: JSON.stringify(egg.startupDetection),
      logs: JSON.stringify(egg.configLogs),
      stop: egg.stopCommand,
    },
    scripts: {
      installation: {
        script: egg.installScript,
        container: egg.installContainer,
        entrypoint: egg.installEntrypoint,
      },
    },
    variables: egg.variables.map((variable) => ({
      name: variable.name,
      description: variable.description,
      env_variable: variable.envName,
      default_value: variable.defaultValue,
      user_viewable: variable.userViewable,
      user_editable: variable.userEditable,
      rules: variable.rules,
      field_type: "text",
    })),
  };
}

/** Export im Pelican-Format (config.* als Objekte, Regeln als Liste, mit UUID). */
export function toPelicanEgg(
  egg: EggDefinition & { uuid: string },
  exportedAt: Date,
): Record<string, unknown> {
  return {
    _comment: EXPORT_COMMENT,
    meta: { version: "PLCN_v2", update_url: egg.updateUrl },
    exported_at: exportedAt.toISOString(),
    name: egg.name,
    author: egg.author,
    uuid: egg.uuid,
    description: egg.description,
    features: egg.features,
    docker_images: egg.dockerImages,
    file_denylist: egg.fileDenylist,
    startup: egg.startup,
    config: {
      files: egg.configFiles,
      startup: egg.startupDetection,
      logs: egg.configLogs,
      stop: egg.stopCommand,
    },
    scripts: {
      installation: {
        script: egg.installScript,
        container: egg.installContainer,
        entrypoint: egg.installEntrypoint,
      },
    },
    variables: egg.variables.map((variable) => ({
      name: variable.name,
      description: variable.description,
      env_variable: variable.envName,
      default_value: variable.defaultValue,
      user_viewable: variable.userViewable,
      user_editable: variable.userEditable,
      rules: variable.rules === "" ? [] : variable.rules.split("|"),
      sort: variable.sort,
    })),
  };
}

/** Dateiname für den Export, z. B. egg-garrys-mod.json. */
export function eggExportFilename(name: string): string {
  const slug = name
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return `egg-${slug || "export"}.json`;
}
