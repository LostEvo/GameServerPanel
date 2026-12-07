import { describe, expect, it } from "vitest";
import { ADMIN_PERMISSIONS } from "@gsp/shared";
import { parseRolePermissions, resolveAdminPermissions } from "./permissions";

describe("Admin-Rechte", () => {
  it("gibt Root-Admins alle Rechte", () => {
    expect(resolveAdminPermissions({ rootAdmin: true, adminRole: null })).toEqual([...ADMIN_PERMISSIONS]);
  });

  it("nutzt die Rolle inklusive Leserechten", () => {
    expect(
      resolveAdminPermissions({ rootAdmin: false, adminRole: { permissions: ["users.manage"] } }),
    ).toEqual(["users.read", "users.manage"]);
    expect(resolveAdminPermissions({ rootAdmin: false, adminRole: null })).toEqual([]);
  });

  it("verwirft unbekannte und kaputte Einträge", () => {
    expect(parseRolePermissions(["nodes.read", "rocket.launch", 5])).toEqual(["nodes.read"]);
    expect(parseRolePermissions("kaputt")).toEqual([]);
  });
});
