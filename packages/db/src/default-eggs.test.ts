import { readdir } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import {
  checkRules,
  isReservedEnvName,
  parseEggFile,
  toPterodactylEgg,
  validateVariableValue,
} from "@gsp/shared";
import { DEFAULT_EGGS, DEFAULT_EGGS_DIR, DEFAULT_NESTS, loadDefaultEgg } from "./default-eggs";

describe("mitgelieferte Eggs", () => {
  it("jede Datei im Verzeichnis ist eingetragen", async () => {
    const files = (await readdir(DEFAULT_EGGS_DIR)).filter((file) => file.endsWith(".json")).sort();
    expect(files).toEqual(DEFAULT_EGGS.map((entry) => entry.file).sort());
    const nestKeys = new Set(DEFAULT_NESTS.map((nest) => nest.key));
    expect(DEFAULT_EGGS.every((entry) => nestKeys.has(entry.nest))).toBe(true);
  });

  it("UUIDs sind eindeutig", async () => {
    const eggs = await Promise.all(DEFAULT_EGGS.map((entry) => loadDefaultEgg(entry.file)));
    const uuids = [...eggs.map((egg) => egg.uuid), ...DEFAULT_NESTS.map((nest) => nest.uuid)];
    expect(new Set(uuids).size).toBe(uuids.length);
  });

  for (const entry of DEFAULT_EGGS) {
    it(`${entry.file}: Regeln, Standardwerte, Platzhalter und Rundlauf`, async () => {
      const egg = await loadDefaultEgg(entry.file);
      expect(egg.installScript.startsWith("#!/bin/bash\n")).toBe(true);
      expect(egg.installScript).not.toContain("\r");
      const envNames = new Set(egg.variables.map((variable) => variable.envName));
      for (const variable of egg.variables) {
        expect(checkRules(variable.rules), variable.envName).toEqual({ unknown: [], invalid: [] });
        // Pflichtwerte ohne Vorgabe (z. B. Lizenzschlüssel) muss der Nutzer setzen
        if (variable.defaultValue !== "") {
          expect(validateVariableValue(variable.defaultValue, variable.rules), variable.envName).toBeNull();
        }
      }
      // Jeder {{NAME}} im Startbefehl ist eine Variable des Eggs oder vom Daemon gesetzt
      for (const match of egg.startup.matchAll(/\{\{([A-Z0-9_]+)\}\}/g)) {
        const name = match[1] ?? "";
        expect(envNames.has(name) || isReservedEnvName(name), name).toBe(true);
      }
      const again = parseEggFile(JSON.stringify(toPterodactylEgg(egg, new Date(0))));
      expect(again.ok && again.egg).toEqual({ ...egg, uuid: null });
    });
  }
});
