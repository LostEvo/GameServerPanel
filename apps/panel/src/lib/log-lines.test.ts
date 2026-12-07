import { describe, expect, it } from "vitest";
import { parseLogLine, splitMatches, stripAnsi } from "./log-lines";

describe("Konsolen-Log", () => {
  it("zerlegt Zeit, Art und Text", () => {
    expect(parseLogLine("18:45:01 [GSP] Server startet")).toEqual({
      time: "18:45:01",
      text: "[GSP] Server startet",
      kind: "system",
    });
    expect(parseLogLine("18:45:02 [Installation] apt").kind).toBe("install");
    expect(parseLogLine("18:45:03 > list").kind).toBe("command");
    expect(parseLogLine("18:45:04 \x1b[32mDone\x1b[0m")).toEqual({
      time: "18:45:04",
      text: "Done",
      kind: "output",
    });
    expect(parseLogLine("ohne Zeit")).toEqual({ time: null, text: "ohne Zeit", kind: "output" });
  });

  it("entfernt Steuersequenzen", () => {
    expect(stripAnsi("\x1b]0;Titel\x07Text\x1b[1;31m!\x1b[0m")).toBe("Text!");
    expect(stripAnsi("\x1b]8;;https://x\x1b\\Link\x1b]8;;\x1b\\")).toBe("Link");
  });

  it("markiert Fundstellen ohne Beachtung der Schreibweise", () => {
    expect(splitMatches("Server ABGESTÜRZT, abgestürzt", "abgestürzt")).toEqual([
      { text: "Server ", match: false },
      { text: "ABGESTÜRZT", match: true },
      { text: ", ", match: false },
      { text: "abgestürzt", match: true },
    ]);
    expect(splitMatches("abc", "")).toEqual([{ text: "abc", match: false }]);
    expect(splitMatches("abc", "x")).toEqual([{ text: "abc", match: false }]);
  });
});
