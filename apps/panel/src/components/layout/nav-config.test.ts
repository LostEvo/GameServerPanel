import { describe, expect, it } from "vitest";
import { isNavItemActive, NAV_SECTIONS, visibleNavItemIds } from "./nav-config";

describe("Navigation", () => {
  it("zeigt Admin-Einträge nur mit Recht", () => {
    expect(visibleNavItemIds([])).toEqual(["servers", "account"]);
    expect(visibleNavItemIds(["users.read", "overview.read"])).toEqual([
      "servers",
      "account",
      "admin.status",
      "admin.users",
    ]);
  });

  it("erkennt aktive Einträge inklusive Unterseiten", () => {
    const users = NAV_SECTIONS[1]?.items.find((item) => item.id === "admin.users");
    expect(users).toBeDefined();
    if (users) {
      expect(isNavItemActive(users, "/admin/users/abc")).toBe(true);
      expect(isNavItemActive(users, "/admin/usersx")).toBe(false);
    }
  });
});
