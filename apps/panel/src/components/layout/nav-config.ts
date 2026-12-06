import type { Route } from "next";
import type { LucideIcon } from "lucide-react";
import { ActivityIcon } from "lucide-react";

export interface NavItem {
  id: string;
  href: Route;
  /** Schlüssel unter "nav.items" in messages/*.json */
  labelKey: "status";
  icon: LucideIcon;
  /** "prefix": aktiv auch auf Unterseiten */
  match: "exact" | "prefix";
}

export interface NavSection {
  id: string;
  /** Schlüssel unter "nav.sections" in messages/*.json */
  labelKey: "admin";
  items: NavItem[];
}

/**
 * Navigation der Seitenleiste. Jeder Ausbauschritt trägt hier seine Seiten ein;
 * welche Einträge ein Nutzer sieht, entscheidet der Server über `visibleItemIds`.
 */
export const NAV_SECTIONS: NavSection[] = [
  {
    id: "admin",
    labelKey: "admin",
    items: [
      { id: "admin.status", href: "/admin/status", labelKey: "status", icon: ActivityIcon, match: "prefix" },
    ],
  },
];

export function isNavItemActive(item: NavItem, pathname: string): boolean {
  if (item.match === "exact") {
    return pathname === item.href;
  }
  return pathname === item.href || pathname.startsWith(`${item.href}/`);
}
