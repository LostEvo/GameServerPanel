import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { DAEMON_API_VERSION, daemonMetricsSchema, daemonSystemSchema } from "./protocol";
import {
  daemonInstallLogSchema,
  daemonServerConfigSchema,
  daemonServerDetailSchema,
  daemonServerListSchema,
  daemonServerStateSchema,
} from "./servers";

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

  it("Server-Konfiguration, die der Daemon annimmt, passt zum Schema des Panels", () => {
    const config = daemonServerConfigSchema.parse(contract("server-config"));
    expect(config.stop).toEqual({ type: "command", value: "stop" });
  });

  it("Server-Antworten passen zu den Schemas", () => {
    expect(daemonServerStateSchema.parse(contract("server-state")).state).toBe("offline");
    expect(daemonServerListSchema.parse(contract("server-list")).servers).toHaveLength(1);
    const detail = daemonServerDetailSchema.parse(contract("server-detail"));
    expect(detail.state).toBe("running");
    expect(detail.console.length).toBeGreaterThan(0);
    expect(daemonInstallLogSchema.parse(contract("server-install-log")).running).toBe(false);
  });
});
