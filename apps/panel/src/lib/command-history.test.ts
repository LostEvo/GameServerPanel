import { describe, expect, it } from "vitest";
import { browseHistory, COMMAND_HISTORY_LIMIT, loadCommandHistory, rememberCommand } from "./command-history";

function memoryStorage() {
  const data = new Map<string, string>();
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => {
      data.set(key, value);
    },
  };
}

describe("Befehlsverlauf", () => {
  it("speichert pro Server, ohne direkte Wiederholungen und begrenzt", () => {
    const storage = memoryStorage();
    let history = rememberCommand(storage, "a", [], "list");
    history = rememberCommand(storage, "a", history, "list");
    history = rememberCommand(storage, "a", history, "say hi");
    expect(loadCommandHistory(storage, "a")).toEqual(["list", "say hi"]);
    expect(loadCommandHistory(storage, "b")).toEqual([]);
    for (let i = 0; i < COMMAND_HISTORY_LIMIT + 5; i++) {
      history = rememberCommand(storage, "a", history, `cmd ${i}`);
    }
    expect(loadCommandHistory(storage, "a")).toHaveLength(COMMAND_HISTORY_LIMIT);
  });

  it("verträgt kaputten oder fehlenden Speicher", () => {
    const storage = memoryStorage();
    storage.setItem("gsp:console-history:a", "{kaputt");
    expect(loadCommandHistory(storage, "a")).toEqual([]);
    expect(loadCommandHistory(null, "a")).toEqual([]);
    const throwing = {
      getItem: () => null,
      setItem: () => {
        throw new Error("voll");
      },
    };
    expect(rememberCommand(throwing, "a", [], "x")).toEqual(["x"]);
  });

  it("blättert und stellt die angefangene Eingabe wieder her", () => {
    const history = ["eins", "zwei"];
    let state = browseHistory(history, 2, "up", "dr");
    expect(state).toEqual({ position: 1, value: "zwei" });
    state = browseHistory(history, state.position, "up", "dr");
    expect(state).toEqual({ position: 0, value: "eins" });
    expect(browseHistory(history, 0, "up", "dr")).toEqual({ position: 0, value: "eins" });
    state = browseHistory(history, 1, "down", "dr");
    expect(state).toEqual({ position: 2, value: "dr" });
  });
});
