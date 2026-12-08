import { describe, expect, it } from "vitest";
import {
  ADMIN_PERMISSIONS,
  SERVER_PERMISSIONS,
  hasAllPermissions,
  hasPermission,
  isValidApiScope,
  mergeSubuserPermissions,
  permissionMatches,
  removedServerPermissions,
  restrictToGrantable,
  serverPermissionListSchema,
  withImpliedAdminPermissions,
  withImpliedServerPermissions,
} from "./index";

describe("Server-Rechte", () => {
  it("enthält jede Gruppe mit Aktion genau einmal", () => {
    expect(new Set(SERVER_PERMISSIONS).size).toBe(SERVER_PERMISSIONS.length);
    expect(SERVER_PERMISSIONS).toContain("control.console.write");
    expect(SERVER_PERMISSIONS).toContain("file.read-content");
    expect(SERVER_PERMISSIONS).toContain("logs.download");
  });

  it("ergänzt implizite Rechte transitiv", () => {
    expect(withImpliedServerPermissions(["file.update"])).toEqual([
      "file.read",
      "file.read-content",
      "file.update",
    ]);
    expect(withImpliedServerPermissions(["control.console.write"])).toEqual([
      "control.console.read",
      "control.console.write",
    ]);
  });

  it("lehnt unbekannte Rechte im Schema ab und entfernt Duplikate", () => {
    expect(serverPermissionListSchema.safeParse(["control.start", "control.fly"]).success).toBe(false);
    expect(serverPermissionListSchema.parse(["control.start", "control.start"])).toEqual(["control.start"]);
  });
});

describe("Platzhalter", () => {
  it("erkennt exakte Treffer, * und Präfixe", () => {
    expect(permissionMatches("control.start", "control.start")).toBe(true);
    expect(permissionMatches("*", "admin.nodes.manage")).toBe(true);
    expect(permissionMatches("control.*", "control.console.read")).toBe(true);
    expect(permissionMatches("control.*", "controlx.start")).toBe(false);
    expect(permissionMatches("control.console.*", "control.start")).toBe(false);
  });

  it("prüft Listen", () => {
    expect(hasPermission(["file.*"], "file.delete")).toBe(true);
    expect(hasPermission(["file.read"], "file.delete")).toBe(false);
    expect(hasAllPermissions(["file.*", "control.start"], ["file.read", "control.start"])).toBe(true);
    expect(hasAllPermissions(["file.*"], ["file.read", "control.start"])).toBe(false);
  });

  it("lässt nur eigene Rechte weitergeben", () => {
    expect(
      restrictToGrantable(["control.*", "file.read"], ["control.kill", "file.delete", "file.read"]),
    ).toEqual(["control.kill", "file.read"]);
  });
});

describe("API-Scopes", () => {
  it("akzeptiert bekannte Scopes und passende Platzhalter", () => {
    expect(isValidApiScope("account.read")).toBe(true);
    expect(isValidApiScope("admin.nodes.manage")).toBe(true);
    expect(isValidApiScope("admin.*")).toBe(true);
    expect(isValidApiScope("control.console.*")).toBe(true);
    expect(isValidApiScope("*")).toBe(true);
  });

  it("lehnt Unbekanntes ab", () => {
    expect(isValidApiScope("admin.rocket.launch")).toBe(false);
    expect(isValidApiScope("rocket.*")).toBe(false);
    expect(isValidApiScope("")).toBe(false);
  });
});

describe("Admin-Rechte", () => {
  it("ergänzt Leserechte", () => {
    expect(withImpliedAdminPermissions(["nodes.manage"])).toEqual(["nodes.read", "nodes.manage"]);
    expect(new Set(ADMIN_PERMISSIONS).size).toBe(ADMIN_PERMISSIONS.length);
  });
});

describe("Sub-User-Rechte ändern", () => {
  it("ändert nur vergebbare Rechte und behält die übrigen", () => {
    const result = mergeSubuserPermissions({
      requested: ["control.start", "file.delete"],
      existing: ["control.stop", "backup.create"],
      grantable: ["control.start", "control.stop", "file.read", "file.delete"],
    });
    // control.stop entzogen, backup.create bleibt (nicht vergebbar), Leserechte ergänzt
    expect(result).toEqual(["control.start", "file.read", "file.delete", "backup.create", "backup.read"]);
  });

  it("vergibt keine fremden Rechte", () => {
    expect(
      mergeSubuserPermissions({
        requested: ["settings.reinstall"],
        existing: [],
        grantable: ["control.start"],
      }),
    ).toEqual([]);
  });

  it("findet entzogene Rechte", () => {
    expect(removedServerPermissions(["control.start", "file.read"], ["file.read"])).toEqual([
      "control.start",
    ]);
    expect(removedServerPermissions(["file.read"], ["file.read", "control.start"])).toEqual([]);
  });
});
