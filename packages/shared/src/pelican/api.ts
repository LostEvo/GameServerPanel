import { z } from "zod";

/**
 * Antworten der Application-API von Pelican (/api/application, Envelope wie bei Pterodactyl):
 * ein Eintrag ist { object, attributes }, eine Liste { object: "list", data: [...], meta.pagination },
 * Includes stehen unter attributes.relationships.<name>.
 *
 * Die Schemas sind bewusst nachsichtig: Unbekannte Felder werden ignoriert, und wo Pelican-Versionen
 * sich unterscheiden (z. B. oom_killer gegenüber oom_disabled), sind beide Varianten erlaubt.
 */

const id = z.number().int().nonnegative();
const nullableString = z
  .string()
  .nullish()
  .transform((value) => value ?? null);

export const pelicanPaginationSchema = z.object({
  total: z.number().int().nonnegative(),
  count: z.number().int().nonnegative(),
  per_page: z.number().int().positive(),
  current_page: z.number().int().positive(),
  total_pages: z.number().int().nonnegative(),
});

function item<T extends z.ZodType>(attributes: T) {
  return z.object({ object: z.string(), attributes });
}

/** Liste mit oder ohne Seiteninformation (Includes haben keine). */
export function pelicanList<T extends z.ZodType>(attributes: T) {
  return z.object({
    object: z.literal("list"),
    data: z.array(item(attributes)),
    meta: z.object({ pagination: pelicanPaginationSchema.optional() }).optional(),
  });
}

export const pelicanUserSchema = z.object({
  id,
  uuid: z.string(),
  username: z.string().min(1).max(191),
  email: z.string().min(3).max(191),
  root_admin: z.boolean().optional().default(false),
  language: z.string().nullish(),
});
export type PelicanUser = z.infer<typeof pelicanUserSchema>;

export const pelicanNodeSchema = z.object({
  id,
  uuid: z.string().optional(),
  name: z.string(),
  fqdn: z.string(),
  scheme: z.string().optional(),
  daemon_listen: z.number().int().optional(),
  daemon_sftp: z.number().int().optional(),
  daemon_base: z.string().optional(),
  memory: z.number().int().optional(),
  disk: z.number().int().optional(),
});
export type PelicanNode = z.infer<typeof pelicanNodeSchema>;

export const pelicanAllocationSchema = z.object({
  id,
  ip: z.string(),
  alias: nullableString,
  port: z.number().int().min(1).max(65_535),
  notes: nullableString,
  assigned: z.boolean().optional(),
});
export type PelicanAllocation = z.infer<typeof pelicanAllocationSchema>;

export const pelicanEggSchema = z.object({
  id,
  uuid: z.string(),
  name: z.string(),
  author: z.string().nullish(),
});
export type PelicanEgg = z.infer<typeof pelicanEggSchema>;

/** Nest aus Pterodactyl (GET /api/application/nests). */
export const pterodactylNestSchema = z.object({ id, name: z.string() });

const pterodactylEggVariableSchema = z.object({
  name: z.string(),
  description: z.string().nullish(),
  env_variable: z.string(),
  default_value: z.union([z.string(), z.number()]).nullish(),
  user_viewable: z.union([z.boolean(), z.number()]).nullish(),
  user_editable: z.union([z.boolean(), z.number()]).nullish(),
  rules: z.string().nullish(),
});

/** Ziel einer Vererbung ("extends"): Pterodactyl liefert die ID eines anderen Eggs oder null. */
const extendsId = z.union([id, z.string().regex(/^\d+$/).transform(Number)]).nullish();

/**
 * Egg aus Pterodactyl (GET /api/application/nests/{nest}/eggs?include=variables). Einen Export wie bei
 * Pelican gibt es dort nicht; die Datei im Format PTDL_v2 baut pterodactylEggExport daraus.
 */
export const pterodactylEggSchema = pelicanEggSchema.extend({
  description: z.string().nullish(),
  docker_image: z.string().nullish(),
  docker_images: z.record(z.string(), z.string()).nullish(),
  startup: z.string().nullish(),
  config: z
    .object({
      files: z.unknown().optional(),
      startup: z.unknown().optional(),
      logs: z.unknown().optional(),
      stop: z.string().nullish(),
      file_denylist: z.array(z.string()).nullish(),
      extends: extendsId,
    })
    .nullish(),
  script: z
    .object({
      install: z.string().nullish(),
      entry: z.string().nullish(),
      container: z.string().nullish(),
      extends: extendsId,
    })
    .nullish(),
  relationships: z.object({ variables: pelicanList(pterodactylEggVariableSchema).optional() }).optional(),
});
export type PterodactylEgg = z.infer<typeof pterodactylEggSchema>;

const pelicanServerVariableSchema = z.object({
  env_variable: z.string(),
  server_value: z.string().nullish(),
  default_value: z.string().nullish(),
});

const pelicanSubuserSchema = z.object({
  user_id: id,
  /** Liste von Rechten; ältere Versionen liefern teils ein Objekt mit Rechten als Werten */
  permissions: z
    .union([z.array(z.string()), z.record(z.string(), z.string())])
    .transform((value) => (Array.isArray(value) ? value : Object.values(value))),
});

const numberish = z.union([
  z.number(),
  z
    .string()
    .regex(/^-?\d+$/)
    .transform(Number),
]);

export const pelicanServerSchema = z.object({
  id,
  uuid: z.string(),
  identifier: z.string().optional(),
  external_id: nullableString,
  name: z.string(),
  description: nullableString,
  suspended: z.boolean().optional().default(false),
  limits: z.object({
    memory: numberish,
    swap: numberish,
    disk: numberish,
    io: numberish.nullish(),
    cpu: numberish,
    threads: nullableString,
    oom_killer: z.boolean().optional(),
    oom_disabled: z.boolean().optional(),
  }),
  feature_limits: z
    .object({
      databases: numberish.nullish(),
      allocations: numberish.nullish(),
      backups: numberish.nullish(),
    })
    .optional(),
  user: id,
  node: id,
  allocation: id.nullish(),
  egg: id,
  container: z.object({
    startup_command: z.string(),
    image: z.string(),
    environment: z.record(z.string(), z.unknown()).optional(),
  }),
  relationships: z
    .object({
      allocations: pelicanList(pelicanAllocationSchema).optional(),
      variables: pelicanList(pelicanServerVariableSchema).optional(),
      subusers: pelicanList(pelicanSubuserSchema).optional(),
    })
    .optional(),
});
export type PelicanServer = z.infer<typeof pelicanServerSchema>;

/** Ein Egg mit dem Ergebnis von GET /eggs/{id}/export (PLCN-JSON) bzw. dem Grund, warum es fehlt. */
export interface PelicanEggExport extends PelicanEgg {
  exportText: string | null;
  exportError: string | null;
}

/** Welches Panel geantwortet hat; Pterodactyl hat dieselbe API, aber Eggs nur unter /nests. */
export type ImportSourcePanel = "pelican" | "pterodactyl";

/** Alles, was das Panel beim Lesen aus Pelican bzw. Pterodactyl holt; wird im ImportRun gespeichert. */
export interface PelicanSnapshot {
  /** Fehlt bei Läufen, die vor der Pterodactyl-Unterstützung gespeichert wurden (= Pelican) */
  source?: ImportSourcePanel;
  url: string;
  fetchedAt: string;
  users: PelicanUser[];
  nodes: PelicanNode[];
  eggs: PelicanEggExport[];
  servers: PelicanServer[];
}

export const pelicanSnapshotSchema: z.ZodType<PelicanSnapshot> = z.object({
  source: z.enum(["pelican", "pterodactyl"]).optional(),
  url: z.string(),
  fetchedAt: z.string(),
  users: z.array(pelicanUserSchema),
  nodes: z.array(pelicanNodeSchema),
  eggs: z.array(
    pelicanEggSchema.extend({
      exportText: z.string().nullable(),
      exportError: z.string().nullable(),
    }),
  ),
  servers: z.array(pelicanServerSchema),
});

/** Application-API-Keys von Pelican beginnen mit "papp_" (Konto-Keys mit "pacc_"), Pterodactyl mit "ptla_". */
export const pelicanApiKeySchema = z
  .string()
  .trim()
  .min(16)
  .max(256)
  .regex(/^[A-Za-z0-9_.-]+$/);

/** Basisadresse des Pelican-Panels, z. B. https://panel.example.com (ohne /api). */
export const pelicanUrlSchema = z
  .string()
  .trim()
  .max(512)
  .pipe(z.url({ protocol: /^https?$/ }))
  .transform((value) => value.replace(/\/+$/, "").replace(/\/api(\/application)?$/, ""));
