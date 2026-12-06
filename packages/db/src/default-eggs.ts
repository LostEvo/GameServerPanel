import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { parseEggFile, type EggDefinition } from "@gsp/shared";
import type { DatabaseClient } from "./client";
import { createEggFromDefinition } from "./eggs";

/** Verzeichnis der mitgelieferten Egg-Dateien (Pterodactyl-Format PTDL_v2). */
export const DEFAULT_EGGS_DIR = resolve(import.meta.dirname, "../eggs");

export const DEFAULT_NESTS = [
  {
    key: "minecraft",
    uuid: "baa93811-1524-4bb0-8b6d-b23e841fc9b8",
    name: "Minecraft",
    description: "Minecraft: Java Edition",
  },
  {
    key: "source",
    uuid: "fd9318aa-ec22-4aca-a5e6-629e27b11c8c",
    name: "Source Engine",
    description: "Spiele auf der Source Engine von Valve, z. B. Garry's Mod.",
  },
  {
    key: "fivem",
    uuid: "28ee158e-d3d7-4dcc-919e-33c45abd044d",
    name: "FiveM",
    description: "GTA-V-Multiplayer über Cfx.re",
  },
] as const;

type NestKey = (typeof DEFAULT_NESTS)[number]["key"];

export const DEFAULT_EGGS: readonly { file: string; nest: NestKey }[] = [
  { file: "minecraft-paper.json", nest: "minecraft" },
  { file: "minecraft-vanilla.json", nest: "minecraft" },
  { file: "garrys-mod.json", nest: "source" },
  { file: "fivem-txadmin.json", nest: "fivem" },
];

export const DEFAULT_EGG_AUTHOR = "eggs@gameserverpanel.local";

/** Liest und prüft eine mitgelieferte Egg-Datei. Fehler hier sind Fehler im Repository. */
export async function loadDefaultEgg(file: string): Promise<EggDefinition & { uuid: string }> {
  const result = parseEggFile(await readFile(resolve(DEFAULT_EGGS_DIR, file), "utf8"));
  if (!result.ok) {
    throw new Error(`Standard-Egg ${file} ungültig: ${JSON.stringify(result.error)}`);
  }
  if (!result.egg.uuid) {
    throw new Error(`Standard-Egg ${file} hat keine UUID.`);
  }
  return { ...result.egg, uuid: result.egg.uuid };
}

/**
 * Legt fehlende Standard-Nests und -Eggs an (Zuordnung über die UUID). Bestehende Einträge bleiben
 * unverändert, damit Anpassungen der Admins erhalten bleiben; gelöschte Standard-Eggs kommen beim
 * nächsten Seed wieder.
 */
export async function seedDefaultEggs(db: DatabaseClient): Promise<{ nests: number; eggs: number }> {
  const nestIds = new Map<NestKey, string>();
  let createdNests = 0;
  for (const nest of DEFAULT_NESTS) {
    const existing =
      (await db.nest.findUnique({ where: { uuid: nest.uuid }, select: { id: true } })) ??
      (await db.nest.findUnique({ where: { name: nest.name }, select: { id: true } }));
    if (existing) {
      nestIds.set(nest.key, existing.id);
      continue;
    }
    const created = await db.nest.create({
      data: { uuid: nest.uuid, name: nest.name, description: nest.description, author: DEFAULT_EGG_AUTHOR },
      select: { id: true },
    });
    nestIds.set(nest.key, created.id);
    createdNests += 1;
  }

  let createdEggs = 0;
  for (const entry of DEFAULT_EGGS) {
    const definition = await loadDefaultEgg(entry.file);
    const nestId = nestIds.get(entry.nest);
    if (!nestId) {
      throw new Error(`Nest ${entry.nest} fehlt.`);
    }
    const exists = await db.egg.findUnique({ where: { uuid: definition.uuid }, select: { id: true } });
    const nameTaken = await db.egg.findFirst({
      where: { nestId, name: definition.name },
      select: { id: true },
    });
    if (exists || nameTaken) {
      continue;
    }
    await db.$transaction((tx) => createEggFromDefinition(tx, { nestId, uuid: definition.uuid, definition }));
    createdEggs += 1;
  }
  return { nests: createdNests, eggs: createdEggs };
}
