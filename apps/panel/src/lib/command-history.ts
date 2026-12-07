/** Verlauf der Konsolenbefehle eines Servers, im localStorage des Browsers. */

export const COMMAND_HISTORY_LIMIT = 100;

const storageKey = (serverKey: string) => `gsp:console-history:${serverKey}`;

export interface HistoryStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export function loadCommandHistory(storage: HistoryStorage | null, serverKey: string): string[] {
  if (!storage) {
    return [];
  }
  try {
    const parsed: unknown = JSON.parse(storage.getItem(storageKey(serverKey)) ?? "[]");
    return Array.isArray(parsed)
      ? parsed.filter((entry): entry is string => typeof entry === "string").slice(-COMMAND_HISTORY_LIMIT)
      : [];
  } catch {
    return [];
  }
}

/** Hängt einen Befehl an; direkte Wiederholungen werden nicht doppelt gespeichert. */
export function rememberCommand(
  storage: HistoryStorage | null,
  serverKey: string,
  history: readonly string[],
  command: string,
): string[] {
  const next =
    history.at(-1) === command ? [...history] : [...history, command].slice(-COMMAND_HISTORY_LIMIT);
  try {
    storage?.setItem(storageKey(serverKey), JSON.stringify(next));
  } catch {
    // Speicher voll oder gesperrt (privater Modus): Verlauf gilt dann nur für diese Seite
  }
  return next;
}

/**
 * Blättern mit Pfeil hoch/runter. position ist der Index im Verlauf oder history.length für die aktuelle
 * Eingabe; draft ist der Text, der vor dem Blättern im Feld stand.
 */
export function browseHistory(
  history: readonly string[],
  position: number,
  direction: "up" | "down",
  draft: string,
): { position: number; value: string } {
  const next = direction === "up" ? Math.max(0, position - 1) : Math.min(history.length, position + 1);
  return { position: next, value: next === history.length ? draft : (history[next] ?? draft) };
}
