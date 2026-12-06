import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { DAEMON_API_VERSION, daemonMetricsSchema, daemonSystemSchema } from "./protocol";

/** Antworten des Go-Daemons, erzeugt von daemon/internal/api/api_test.go (make contract). */
function contract(name: string): unknown {
  const path = fileURLToPath(new URL(`../../../../daemon/testdata/contract/${name}.json`, import.meta.url));
  return JSON.parse(readFileSync(path, "utf8"));
}

describe("Vertrag mit dem Go-Daemon", () => {
  it("GET /api/system passt zum Schema", () => {
    const system = daemonSystemSchema.parse(contract("system"));
    expect(system.apiVersion).toBe(DAEMON_API_VERSION);
  });

  it("GET /api/metrics passt zum Schema", () => {
    const metrics = daemonMetricsSchema.parse(contract("metrics"));
    expect(metrics.samples.length).toBeGreaterThan(0);
  });
});
