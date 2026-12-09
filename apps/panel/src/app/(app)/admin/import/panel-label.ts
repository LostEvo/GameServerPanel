import type { ImportPanel } from "@/server/services/pelican-import";

export const PANEL_LABELS: Record<ImportPanel, string> = { pelican: "Pelican", pterodactyl: "Pterodactyl" };

/**
 * Die Texte der Vorschau und der Übersicht nennen das alte Panel ({panel}) und seinen Volume-Ordner
 * ({volumes}). Gibt eine Übersetzungsfunktion zurück, die beide Werte bei jedem Aufruf mitgibt.
 */
export function withPanelValues<T extends (...args: never[]) => unknown>(t: T, panel: ImportPanel): T {
  const values = { panel: PANEL_LABELS[panel], volumes: `/var/lib/${panel}/volumes` };
  const call = t as unknown as (key: string, more?: Record<string, unknown>, ...rest: unknown[]) => unknown;
  return ((key: string, more?: Record<string, unknown>, ...rest: unknown[]) =>
    call(key, { ...values, ...more }, ...rest)) as unknown as T;
}
