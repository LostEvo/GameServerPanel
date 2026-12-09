import type { PterodactylEgg } from "./api";

/**
 * Pterodactyl hat in der Application-API keinen Egg-Export. Aus den Attributen eines Eggs (mit
 * include=variables) entsteht hier dieselbe Datei im Format PTDL_v2, die Pterodactyl beim Export im
 * Admin-Bereich schreibt; der Import liest sie danach wie einen Pelican-Export mit parseEggFile.
 *
 * Eggs können Konfiguration und Installationsskript von einem anderen Egg erben (config.extends,
 * script.extends). Leere Felder werden deshalb entlang dieser Kette aufgefüllt.
 */

const MAX_DEPTH = 10;

function empty(value: unknown): boolean {
  return (
    value === null ||
    value === undefined ||
    value === "" ||
    (Array.isArray(value) && value.length === 0) ||
    (typeof value === "object" && !Array.isArray(value) && Object.keys(value).length === 0)
  );
}

/** Folgt der Vererbung, bis ein Egg einen Wert hat; Kreise und fehlende Eltern enden mit null. */
function inherited<T>(
  egg: PterodactylEgg,
  byId: ReadonlyMap<number, PterodactylEgg>,
  parentOf: (egg: PterodactylEgg) => number | null | undefined,
  read: (egg: PterodactylEgg) => T | null | undefined,
): T | null {
  let current: PterodactylEgg | undefined = egg;
  const seen = new Set<number>();
  for (let depth = 0; current && depth < MAX_DEPTH && !seen.has(current.id); depth += 1) {
    seen.add(current.id);
    const value = read(current);
    if (!empty(value)) {
      return value as T;
    }
    const parent = parentOf(current);
    current = parent === null || parent === undefined ? undefined : byId.get(parent);
  }
  return null;
}

function flag(value: boolean | number | null | undefined, fallback: boolean): boolean {
  return value === null || value === undefined ? fallback : Boolean(value);
}

/** Liefert den Text einer PTDL_v2-Datei für das Egg. */
export function pterodactylEggExport(egg: PterodactylEgg, byId: ReadonlyMap<number, PterodactylEgg>): string {
  const fromConfig = <T>(read: (egg: PterodactylEgg) => T | null | undefined) =>
    inherited(egg, byId, (entry) => entry.config?.extends, read);
  const fromScript = <T>(read: (egg: PterodactylEgg) => T | null | undefined) =>
    inherited(egg, byId, (entry) => entry.script?.extends, read);

  const dockerImages: Record<string, string> = { ...(egg.docker_images ?? {}) };
  if (Object.keys(dockerImages).length === 0 && egg.docker_image) {
    dockerImages[egg.docker_image] = egg.docker_image;
  }
  const variables = (egg.relationships?.variables?.data ?? []).map(({ attributes: variable }) => ({
    name: variable.name,
    description: variable.description ?? "",
    env_variable: variable.env_variable,
    default_value:
      variable.default_value === null || variable.default_value === undefined
        ? ""
        : String(variable.default_value),
    user_viewable: flag(variable.user_viewable, true),
    user_editable: flag(variable.user_editable, true),
    rules: variable.rules ?? "",
    field_type: "text",
  }));

  const file = {
    _comment: "Aus der Application-API von Pterodactyl zusammengesetzt",
    meta: { version: "PTDL_v2", update_url: null },
    name: egg.name,
    author: egg.author ?? "",
    description: egg.description ?? "",
    features: null,
    docker_images: dockerImages,
    file_denylist: fromConfig((entry) => entry.config?.file_denylist) ?? [],
    startup: egg.startup ?? "",
    config: {
      files: fromConfig((entry) => entry.config?.files) ?? {},
      startup: fromConfig((entry) => entry.config?.startup) ?? {},
      logs: fromConfig((entry) => entry.config?.logs) ?? {},
      stop: fromConfig((entry) => entry.config?.stop) ?? "",
    },
    scripts: {
      installation: {
        script: fromScript((entry) => entry.script?.install) ?? "",
        container: fromScript((entry) => entry.script?.container) ?? "alpine:3.4",
        entrypoint: fromScript((entry) => entry.script?.entry) ?? "ash",
      },
    },
    variables,
  };
  return JSON.stringify(file, null, 2);
}
