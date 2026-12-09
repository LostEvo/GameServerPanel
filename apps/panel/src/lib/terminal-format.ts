import { LOG_INSTALL_PREFIX, LOG_SYSTEM_PREFIX } from "@gsp/shared";

const RESET = "\x1b[0m";
/** Akzent #f2a36b (Truecolor) für Meldungen des Daemons */
const SYSTEM = "\x1b[1;38;2;242;163;107m";
/** Grau für Installation und Befehlsecho */
const DIM = "\x1b[38;2;134;140;150m";
const MUTED = "\x1b[38;2;163;168;179m";

/**
 * Bereitet eine Zeile für xterm auf. Farben aus der Ausgabe des Spiels bleiben erhalten, werden aber am
 * Zeilenende zurückgesetzt, damit eine nicht beendete Farbe nicht in die nächste Zeile läuft.
 */
export function formatTerminalLine(kind: "console" | "install", line: string): string {
  if (kind === "install") {
    return `${DIM}${LOG_INSTALL_PREFIX}${RESET}${line}${RESET}\r\n`;
  }
  if (line.startsWith(LOG_SYSTEM_PREFIX)) {
    return `${SYSTEM}${LOG_SYSTEM_PREFIX.trimEnd()}${RESET} ${line.slice(LOG_SYSTEM_PREFIX.length)}${RESET}\r\n`;
  }
  if (line.startsWith("> ")) {
    return `${MUTED}${line}${RESET}\r\n`;
  }
  return `${line}${RESET}\r\n`;
}

/** Nur Links mit http(s) öffnen, immer in neuem Tab ohne Zugriff auf diese Seite. */
export function isSafeLink(uri: string): boolean {
  try {
    const url = new URL(uri);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}
