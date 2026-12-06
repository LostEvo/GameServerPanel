import type { ReactNode } from "react";
import { cookies } from "next/headers";
import { getSettings } from "@/server/settings";
import { NAV_SECTIONS } from "./nav-config";
import { ShellFrame } from "./shell-frame";
import { SIDEBAR_COOKIE, isSidebarCollapsed } from "./sidebar-state";

export async function AppShell({ children }: { children: ReactNode }) {
  const [cookieStore, general] = await Promise.all([cookies(), getSettings("general")]);
  // Bis zur Anmeldung (Schritt 1) sind alle vorhandenen Einträge sichtbar; danach filtert der Server nach Rechten.
  const visibleItemIds = NAV_SECTIONS.flatMap((section) => section.items.map((item) => item.id));

  return (
    <ShellFrame
      branding={{ panelName: general.panelName, logoUrl: general.logoUrl }}
      initialCollapsed={isSidebarCollapsed(cookieStore.get(SIDEBAR_COOKIE)?.value)}
      visibleItemIds={visibleItemIds}
      version={process.env.NEXT_PUBLIC_APP_VERSION ?? "0.0.0"}
    >
      {children}
    </ShellFrame>
  );
}
