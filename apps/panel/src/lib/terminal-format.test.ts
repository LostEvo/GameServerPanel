import { describe, expect, it } from "vitest";
import { formatTerminalLine, isSafeLink } from "./terminal-format";

describe("Terminal-Zeilen", () => {
  it("hebt Meldungen des Daemons, Installation und Befehle hervor", () => {
    expect(formatTerminalLine("console", "[GSP] Server startet")).toBe(
      "\x1b[1;38;2;242;163;107m[GSP]\x1b[0m Server startet\x1b[0m\r\n",
    );
    expect(formatTerminalLine("install", "apt-get update")).toContain("[Installation] \x1b[0mapt-get update");
    expect(formatTerminalLine("console", "> list")).toBe("\x1b[38;2;163;168;179m> list\x1b[0m\r\n");
  });

  it("setzt Farben der Ausgabe am Zeilenende zurück", () => {
    expect(formatTerminalLine("console", "\x1b[31mrot")).toBe("\x1b[31mrot\x1b[0m\r\n");
  });

  it("öffnet nur http(s)-Links", () => {
    expect(isSafeLink("https://example.com/a")).toBe(true);
    expect(isSafeLink("javascript:alert(1)")).toBe(false);
    expect(isSafeLink("file:///etc/passwd")).toBe(false);
    expect(isSafeLink("kein link")).toBe(false);
  });
});
