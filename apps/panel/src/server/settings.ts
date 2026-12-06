import "server-only";
import { cache } from "react";
import {
  SETTINGS_KEYS,
  SETTINGS_SCHEMAS,
  parseSettings,
  type AllSettings,
  type SettingsKey,
  type SettingsValue,
} from "@gsp/shared";
import { db } from "./db";

/** Alle Einstellungen einer Anfrage; React `cache` sorgt für genau eine Datenbankabfrage pro Request. */
export const getAllSettings = cache(async (): Promise<AllSettings> => {
  let stored = new Map<string, unknown>();
  // Beim Build gibt es keine Datenbank; statisch erzeugte Seiten nutzen die Standardwerte.
  if (process.env.NEXT_PHASE === "phase-production-build") {
    return Object.fromEntries(
      SETTINGS_KEYS.map((key) => [key, parseSettings(key, undefined)]),
    ) as AllSettings;
  }
  try {
    const rows = await db().setting.findMany({ where: { key: { in: SETTINGS_KEYS } } });
    stored = new Map(rows.map((row) => [row.key, row.value]));
  } catch (error) {
    // Ohne Datenbank laufen Layout, Fehlerseiten und Systemstatus mit Standardwerten weiter.
    console.error("Einstellungen konnten nicht gelesen werden, verwende Standardwerte.", error);
  }
  return Object.fromEntries(
    SETTINGS_KEYS.map((key) => [key, parseSettings(key, stored.get(key))]),
  ) as AllSettings;
});

export async function getSettings<K extends SettingsKey>(key: K): Promise<SettingsValue<K>> {
  const all = await getAllSettings();
  return all[key];
}

/** Speichert einen Abschnitt vollständig validiert. Teilwerte werden mit dem aktuellen Stand zusammengeführt. */
export async function updateSettings<K extends SettingsKey>(
  key: K,
  patch: Partial<SettingsValue<K>>,
): Promise<SettingsValue<K>> {
  const current = await getSettings(key);
  const next = SETTINGS_SCHEMAS[key].parse({ ...current, ...patch }) as SettingsValue<K>;
  await db().setting.upsert({
    where: { key },
    create: { key, value: next },
    update: { value: next },
  });
  return next;
}
