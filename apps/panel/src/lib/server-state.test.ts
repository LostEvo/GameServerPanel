import { describe, expect, it } from "vitest";
import type { DaemonServerState } from "@gsp/shared";
import { availablePowerActions, displayState } from "./server-state";

const daemon = (state: DaemonServerState["state"], installing = false): DaemonServerState => ({
  uuid: "9f1c2b7e-4d3a-4f5b-8c6d-1e2f3a4b5c6d",
  state,
  installing,
  restoring: false,
  transferring: false,
  suspended: false,
  diskBytes: 0,
  crashes: 0,
  exitCode: null,
  lastError: null,
});

describe("displayState", () => {
  it("lässt Sperre und Installation vor dem Daemon-Zustand gelten", () => {
    expect(displayState("suspended", daemon("running"))).toBe("suspended");
    expect(displayState("installing", daemon("offline"))).toBe("installing");
    expect(displayState(null, daemon("offline", true))).toBe("installing");
    expect(displayState("install_failed", daemon("offline"))).toBe("install_failed");
  });

  it("nutzt sonst den Daemon und meldet fehlende Verbindung", () => {
    expect(displayState(null, daemon("running"))).toBe("running");
    expect(displayState(null, null)).toBe("unreachable");
  });
});

describe("availablePowerActions", () => {
  it("erlaubt nur passende Aktionen", () => {
    expect(availablePowerActions("offline")).toEqual({
      start: true,
      restart: true,
      stop: false,
      kill: false,
    });
    expect(availablePowerActions("running")).toEqual({ start: false, restart: true, stop: true, kill: true });
    expect(availablePowerActions("stopping")).toEqual({
      start: false,
      restart: false,
      stop: false,
      kill: true,
    });
    expect(Object.values(availablePowerActions("installing")).some(Boolean)).toBe(false);
    expect(Object.values(availablePowerActions("suspended")).some(Boolean)).toBe(false);
  });
});
