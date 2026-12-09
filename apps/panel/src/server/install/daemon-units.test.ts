import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { DAEMON_UPDATE_PATH_UNIT, DAEMON_UPDATE_SERVICE_UNIT } from "./daemon-units";

const deployDir = join(import.meta.dirname, "../../../../../deploy/daemon");

describe("eingebettete Units", () => {
  it("stimmen mit deploy/daemon überein", () => {
    expect(DAEMON_UPDATE_PATH_UNIT).toBe(readFileSync(join(deployDir, "gsp-daemon-update.path"), "utf8"));
    expect(DAEMON_UPDATE_SERVICE_UNIT).toBe(
      readFileSync(join(deployDir, "gsp-daemon-update.service"), "utf8"),
    );
  });
});
