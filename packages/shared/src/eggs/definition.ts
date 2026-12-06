import { z } from "zod";

/** Umgebungsvariablen, die der Daemon selbst setzt; Eggs dürfen sie nicht als Variable anlegen (wie Pterodactyl). */
export const RESERVED_ENV_NAMES = [
  "SERVER_MEMORY",
  "SERVER_IP",
  "SERVER_PORT",
  "ENV",
  "HOME",
  "USER",
  "STARTUP",
  "SERVER_UUID",
  "UUID",
] as const;

export function isReservedEnvName(name: string): boolean {
  const upper = name.toUpperCase();
  return (RESERVED_ENV_NAMES as readonly string[]).includes(upper) || upper.startsWith("P_SERVER_");
}

/** Docker-Image-Referenz ohne Leerzeichen, z. B. ghcr.io/parkervcp/yolks:java_21. */
export const dockerImageSchema = z
  .string()
  .trim()
  .min(1)
  .max(191)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._\-/:@]*$/, { error: "validation.dockerImage" });

export const envNameSchema = z
  .string()
  .trim()
  .min(1)
  .max(191)
  .regex(/^[A-Za-z_][A-Za-z0-9_]*$/, { error: "validation.envName" })
  .refine((value) => !isReservedEnvName(value), { error: "validation.envNameReserved" });

const jsonObject = z.record(z.string(), z.unknown());

export const eggVariableSchema = z.object({
  name: z.string().trim().min(1).max(191),
  description: z.string().max(65_535),
  envName: envNameSchema,
  defaultValue: z.string().max(65_535),
  userViewable: z.boolean(),
  userEditable: z.boolean(),
  /** Regeln in Textform, z. B. "required|string|max:20". */
  rules: z.string().trim().max(2000),
  sort: z.number().int().min(0).max(10_000),
});
export type EggVariableDefinition = z.infer<typeof eggVariableSchema>;

/** Internes Egg-Format, unabhängig von Pterodactyl/Pelican; die Grenzen entsprechen der Datenbank. */
export const eggDefinitionSchema = z.object({
  uuid: z.uuid().nullable(),
  name: z.string().trim().min(1).max(64),
  author: z.string().trim().min(1).max(191),
  description: z.string().max(65_535),
  features: z.array(z.string().trim().min(1).max(64)).max(32),
  /** Anzeigename → Image */
  dockerImages: z
    .record(z.string().trim().min(1).max(64), dockerImageSchema)
    .refine((images) => Object.keys(images).length >= 1, { error: "validation.dockerImagesRequired" })
    .refine((images) => Object.keys(images).length <= 20, { error: "validation.dockerImagesTooMany" }),
  fileDenylist: z.array(z.string().trim().min(1).max(255)).max(200),
  startup: z.string().trim().min(1).max(10_000),
  stopCommand: z.string().trim().min(1).max(191),
  configFiles: jsonObject,
  startupDetection: jsonObject,
  configLogs: jsonObject,
  installScript: z.string().max(1024 * 1024),
  installContainer: dockerImageSchema,
  installEntrypoint: z.string().trim().min(1).max(64),
  forceOutgoingIp: z.boolean(),
  updateUrl: z
    .url({ protocol: /^https?$/ })
    .max(512)
    .nullable(),
  variables: z
    .array(eggVariableSchema)
    .max(100)
    .refine(
      (variables) =>
        new Set(variables.map((variable) => variable.envName.toUpperCase())).size === variables.length,
      { error: "validation.envNameDuplicate" },
    ),
});
export type EggDefinition = z.infer<typeof eggDefinitionSchema>;

/** Aufbau von config.files (Pterodactyl): Pfad → { parser, find }. */
export const CONFIG_FILE_PARSERS = ["file", "yaml", "yml", "properties", "ini", "json", "xml"] as const;

export const configFilesSchema = z.record(
  z.string().min(1).max(255),
  z.looseObject({
    parser: z.enum(CONFIG_FILE_PARSERS),
    find: z.record(z.string(), z.unknown()),
  }),
);
