import { LOG_INSTALL_PREFIX, LOG_SYSTEM_PREFIX } from "@gsp/shared";

/** Steuersequenzen (Farben, Titel, Hyperlinks), die in der Textansicht nichts verloren haben. */
// eslint-disable-next-line no-control-regex
const ANSI_PATTERN = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-Z\\-_]/g;

export function stripAnsi(text: string): string {
  return text.replace(ANSI_PATTERN, "");
}

export type LogLineKind = "system" | "install" | "command" | "output";

export interface LogLine {
  /** "HH:MM:SS" oder null bei unerwartetem Format */
  time: string | null;
  text: string;
  kind: LogLineKind;
}

/** Zerlegt eine Zeile des Konsolen-Logs ("HH:MM:SS text"). */
export function parseLogLine(raw: string): LogLine {
  const match = /^(\d{2}:\d{2}:\d{2}) (.*)$/s.exec(raw);
  const time = match?.[1] ?? null;
  const text = stripAnsi(match?.[2] ?? raw);
  let kind: LogLineKind = "output";
  if (text.startsWith(LOG_SYSTEM_PREFIX)) {
    kind = "system";
  } else if (text.startsWith(LOG_INSTALL_PREFIX)) {
    kind = "install";
  } else if (text.startsWith("> ")) {
    kind = "command";
  }
  return { time, text, kind };
}

/** Teilt einen Text an allen Fundstellen (ohne Beachtung der Groß-/Kleinschreibung). */
export function splitMatches(text: string, term: string): { text: string; match: boolean }[] {
  if (term === "") {
    return [{ text, match: false }];
  }
  const parts: { text: string; match: boolean }[] = [];
  const haystack = text.toLocaleLowerCase();
  const needle = term.toLocaleLowerCase();
  let start = 0;
  // Bei Zeichen, deren Kleinschreibung die Länge ändert, stimmen die Positionen nicht: dann nicht markieren.
  if (haystack.length !== text.length) {
    return [{ text, match: false }];
  }
  for (let index = haystack.indexOf(needle); index !== -1; index = haystack.indexOf(needle, start)) {
    if (index > start) {
      parts.push({ text: text.slice(start, index), match: false });
    }
    parts.push({ text: text.slice(index, index + needle.length), match: true });
    start = index + needle.length;
  }
  if (start < text.length) {
    parts.push({ text: text.slice(start), match: false });
  }
  return parts;
}
