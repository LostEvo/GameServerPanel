import type { z } from "zod";
import {
  pelicanEggSchema,
  pelicanList,
  pelicanNodeSchema,
  pelicanServerSchema,
  pelicanUserSchema,
  pterodactylEggSchema,
  pterodactylNestSchema,
  type ImportSourcePanel,
  type PelicanEgg,
  type PelicanEggExport,
  type PelicanSnapshot,
  type PterodactylEgg,
} from "../pelican/api";
import { pterodactylEggExport } from "../pelican/pterodactyl";

/**
 * Liest eine Pelican- oder Pterodactyl-Installation über die Application-API (nur lesend: GET). Nutzer,
 * Nodes, Eggs (mit Export im PLCN- bzw. PTDL_v2-Format) und Server mit Allocations, Variablen und
 * Sub-Usern. Beide Panels haben dieselbe API; nur Eggs liegen bei Pterodactyl unter /nests.
 */

export type PelicanErrorKind =
  | "unreachable"
  | "timeout"
  | "unauthorized"
  | "forbidden"
  | "not_pelican"
  | "http"
  | "invalid_response"
  | "too_large";

export class PelicanError extends Error {
  readonly kind: PelicanErrorKind;
  readonly status: number | null;
  readonly path: string;

  constructor(kind: PelicanErrorKind, message: string, path: string, status: number | null = null) {
    super(message);
    this.name = "PelicanError";
    this.kind = kind;
    this.status = status;
    this.path = path;
  }
}

export interface PelicanClientOptions {
  timeoutMs?: number;
  /** Größte Antwort in Byte (Standard 20 MiB) */
  maxBytes?: number;
  fetchImpl?: typeof fetch;
  now?: () => Date;
}

const PAGE_SIZE = 100;
const MAX_PAGES = 200;

async function readLimited(response: Response, maxBytes: number, path: string): Promise<string> {
  const declared = Number(response.headers.get("content-length") ?? 0);
  if (declared > maxBytes) {
    throw new PelicanError("too_large", "Die Antwort von Pelican ist zu groß.", path, response.status);
  }
  if (!response.body) {
    return "";
  }
  const reader = response.body.getReader() as ReadableStreamDefaultReader<Uint8Array>;
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      throw new PelicanError("too_large", "Die Antwort von Pelican ist zu groß.", path, response.status);
    }
    chunks.push(value);
  }
  return new TextDecoder().decode(Buffer.concat(chunks));
}

class PelicanClient {
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;
  private readonly maxBytes: number;

  constructor(
    private readonly baseUrl: string,
    private readonly apiKey: string,
    options: PelicanClientOptions,
  ) {
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.timeoutMs = options.timeoutMs ?? 20_000;
    this.maxBytes = options.maxBytes ?? 20 * 1024 * 1024;
  }

  /** GET mit Fehlerübersetzung; liefert Status und Text auch bei Fehlern, wenn allowError gesetzt ist. */
  async get(path: string, allowError = false): Promise<{ status: number; text: string }> {
    let response: Response;
    try {
      response = await this.fetchImpl(`${this.baseUrl}${path}`, {
        method: "GET",
        headers: { Authorization: `Bearer ${this.apiKey}`, Accept: "application/json" },
        signal: AbortSignal.timeout(this.timeoutMs),
        // Eine Weiterleitung heißt fast immer: falsche Adresse (Login-Seite), nicht die API
        redirect: "manual",
      });
    } catch (error) {
      if (error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError")) {
        throw new PelicanError("timeout", "Zeitüberschreitung beim Lesen aus Pelican.", path);
      }
      const cause =
        error instanceof Error && error.cause instanceof Error ? error.cause.message : String(error);
      throw new PelicanError("unreachable", cause, path);
    }
    if (response.status >= 300 && response.status < 400) {
      throw new PelicanError(
        "not_pelican",
        "Die Adresse leitet weiter; ist es die Basisadresse des Pelican-Panels?",
        path,
        response.status,
      );
    }
    if (response.status === 401) {
      throw new PelicanError("unauthorized", "Pelican hat den API-Key abgelehnt.", path, 401);
    }
    if (response.status === 403) {
      throw new PelicanError("forbidden", "Dem API-Key fehlen Leserechte.", path, 403);
    }
    const text = await readLimited(response, this.maxBytes, path);
    if (!response.ok && !allowError) {
      throw new PelicanError(
        response.status === 404 ? "not_pelican" : "http",
        `Pelican antwortete mit HTTP ${response.status}.`,
        path,
        response.status,
      );
    }
    return { status: response.status, text };
  }

  async list<T extends z.ZodType>(resource: string, schema: T, include?: string): Promise<z.output<T>[]> {
    const listSchema = pelicanList(schema);
    const result: z.output<T>[] = [];
    for (let page = 1; page <= MAX_PAGES; page += 1) {
      const query = new URLSearchParams({ page: String(page), per_page: String(PAGE_SIZE) });
      if (include) {
        query.set("include", include);
      }
      const path = `/api/application/${resource}?${query.toString()}`;
      const { text } = await this.get(path);
      let json: unknown;
      try {
        json = JSON.parse(text);
      } catch {
        throw new PelicanError(
          "not_pelican",
          "Die Antwort ist kein JSON; ist es die Adresse des Pelican-Panels?",
          path,
        );
      }
      const parsed = listSchema.safeParse(json);
      if (!parsed.success) {
        const issue = parsed.error.issues[0];
        const where = issue ? issue.path.join(".") : "";
        throw new PelicanError("invalid_response", `Unerwartetes Format bei ${resource}: ${where}`, path);
      }
      const entries = (parsed.data as unknown as { data: { attributes: z.output<T> }[] }).data;
      result.push(...entries.map((entry) => entry.attributes));
      const pagination = parsed.data.meta?.pagination;
      if (!pagination || pagination.current_page >= pagination.total_pages) {
        return result;
      }
    }
    throw new PelicanError(
      "too_large",
      `Mehr als ${MAX_PAGES * PAGE_SIZE} Einträge bei ${resource}.`,
      resource,
    );
  }

  /** Export eines Eggs im PLCN-JSON; Fehler gehören zum Egg und brechen das Lesen nicht ab. */
  async eggExport(eggId: number): Promise<{ text: string | null; error: string | null }> {
    const path = `/api/application/eggs/${eggId}/export?format=json`;
    const { status, text } = await this.get(path, true);
    if (status !== 200) {
      return { text: null, error: `HTTP ${status}` };
    }
    try {
      JSON.parse(text);
    } catch {
      return { text: null, error: "invalid_json" };
    }
    return { text, error: null };
  }
}

/**
 * Pelican kennt /api/application/eggs, Pterodactyl nicht (dort 404, Eggs nur je Nest). Ein Key ohne
 * Rechte fällt schon hier mit 401/403 auf.
 */
async function detectPanel(client: PelicanClient): Promise<ImportSourcePanel> {
  const { status } = await client.get("/api/application/eggs?per_page=1", true);
  if (status === 404) {
    const nests = await client.get("/api/application/nests?per_page=1", true);
    if (nests.status === 200) {
      return "pterodactyl";
    }
  }
  return "pelican";
}

/** Alle Eggs aus Pterodactyl, je Nest, mit Variablen. */
async function pterodactylEggs(client: PelicanClient): Promise<PterodactylEgg[]> {
  const nests = await client.list("nests", pterodactylNestSchema);
  const eggs: PterodactylEgg[] = [];
  for (const nest of nests) {
    eggs.push(...(await client.list(`nests/${nest.id}/eggs`, pterodactylEggSchema, "variables")));
  }
  return eggs;
}

function eggSummary(egg: PelicanEgg): PelicanEgg {
  return { id: egg.id, uuid: egg.uuid, name: egg.name, author: egg.author };
}

/**
 * Liest alles, was der Import braucht. Egg-Exporte werden nur für Eggs geholt, die ein Server nutzt.
 * `baseUrl` ist die Adresse des Panels ohne /api (siehe pelicanUrlSchema).
 */
export async function fetchPelicanSnapshot(
  baseUrl: string,
  apiKey: string,
  options: PelicanClientOptions = {},
): Promise<PelicanSnapshot> {
  const client = new PelicanClient(baseUrl, apiKey, options);
  // Nacheinander: Pelican und Pterodactyl drosseln die API (Standard 240 Anfragen pro Minute)
  const source = await detectPanel(client);
  const users = await client.list("users", pelicanUserSchema);
  const nodes = await client.list("nodes", pelicanNodeSchema);
  const servers = await client.list("servers", pelicanServerSchema, "allocations,variables,subusers");
  const used = new Set(servers.map((server) => server.egg));
  const eggs: PelicanEggExport[] = [];
  if (source === "pterodactyl") {
    const eggList = await pterodactylEggs(client);
    const byId = new Map(eggList.map((egg) => [egg.id, egg]));
    for (const egg of eggList) {
      const exportText = used.has(egg.id) ? pterodactylEggExport(egg, byId) : null;
      eggs.push({ ...eggSummary(egg), exportText, exportError: null });
    }
  } else {
    const eggList = await client.list("eggs", pelicanEggSchema);
    for (const egg of eggList) {
      if (used.has(egg.id)) {
        const exported = await client.eggExport(egg.id);
        eggs.push({ ...egg, exportText: exported.text, exportError: exported.error });
      } else {
        eggs.push({ ...egg, exportText: null, exportError: null });
      }
    }
  }
  return {
    source,
    url: baseUrl,
    fetchedAt: (options.now?.() ?? new Date()).toISOString(),
    users,
    nodes,
    eggs,
    servers,
  };
}
