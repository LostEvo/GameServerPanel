"use client";

import { useState, type ReactNode } from "react";
import { MenuIcon, PanelLeftCloseIcon, PanelLeftOpenIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { Brand } from "./brand";
import { LocaleSwitcher } from "./locale-switcher";
import { SidebarNav } from "./sidebar-nav";
import { SIDEBAR_COOKIE } from "./sidebar-state";

export interface ShellBranding {
  panelName: string;
  logoUrl: string | null;
}

/**
 * Grundgerüst: feste Seitenleiste (ab lg), auf kleinen Bildschirmen Kopfzeile mit ausfahrbarer Navigation.
 * Der eingeklappte Zustand kommt serverseitig aus einem Cookie, damit beim Laden nichts springt.
 */
export function ShellFrame({
  branding,
  initialCollapsed,
  visibleItemIds,
  version,
  children,
}: {
  branding: ShellBranding;
  initialCollapsed: boolean;
  visibleItemIds: readonly string[];
  version: string;
  children: ReactNode;
}) {
  const t = useTranslations("common");
  const [collapsed, setCollapsed] = useState(initialCollapsed);
  const [mobileOpen, setMobileOpen] = useState(false);

  function toggleCollapsed() {
    const next = !collapsed;
    setCollapsed(next);
    document.cookie = `${SIDEBAR_COOKIE}=${next ? "collapsed" : "expanded"}; path=/; max-age=31536000; samesite=lax`;
  }

  const subtitle = t("panelSubtitle");

  return (
    <div className="min-h-dvh" data-collapsed={collapsed}>
      {/* Seitenleiste ab lg */}
      <aside
        className={cn(
          "fixed inset-y-0 left-0 z-30 hidden flex-col border-r border-line bg-sunken transition-[width] duration-200 lg:flex",
          collapsed ? "w-(--sidebar-width-collapsed)" : "w-(--sidebar-width)",
        )}
      >
        <Brand
          name={branding.panelName}
          logoUrl={branding.logoUrl}
          subtitle={subtitle}
          collapsed={collapsed}
        />
        <SidebarNav collapsed={collapsed} visibleItemIds={visibleItemIds} />
        <div
          className={cn(
            "flex items-center gap-1 border-t border-line p-2.5",
            collapsed ? "flex-col" : "justify-between",
          )}
        >
          {collapsed ? null : <span className="data px-1.5 text-2xs text-fg-faint">v{version}</span>}
          <div className={cn("flex items-center gap-1", collapsed && "flex-col")}>
            <LocaleSwitcher />
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  onClick={toggleCollapsed}
                  aria-label={collapsed ? t("expandSidebar") : t("collapseSidebar")}
                  aria-expanded={!collapsed}
                >
                  {collapsed ? <PanelLeftOpenIcon /> : <PanelLeftCloseIcon />}
                </Button>
              </TooltipTrigger>
              <TooltipContent side="right">
                {collapsed ? t("expandSidebar") : t("collapseSidebar")}
              </TooltipContent>
            </Tooltip>
          </div>
        </div>
      </aside>

      {/* Kopfzeile unter lg */}
      <header className="sticky top-0 z-20 flex h-14 items-center gap-2 border-b border-line bg-sunken/95 px-3 backdrop-blur-sm lg:hidden">
        <Sheet open={mobileOpen} onOpenChange={setMobileOpen}>
          <SheetTrigger asChild>
            <Button variant="ghost" size="icon" aria-label={t("openMenu")}>
              <MenuIcon />
            </Button>
          </SheetTrigger>
          <SheetContent closeLabel={t("close")}>
            <SheetTitle className="sr-only">{t("navigation")}</SheetTitle>
            <SheetDescription className="sr-only">{branding.panelName}</SheetDescription>
            <Brand name={branding.panelName} logoUrl={branding.logoUrl} subtitle={subtitle} />
            <SidebarNav
              collapsed={false}
              visibleItemIds={visibleItemIds}
              onNavigate={() => {
                setMobileOpen(false);
              }}
            />
            <div className="flex items-center justify-between border-t border-line p-2.5">
              <span className="data px-1.5 text-2xs text-fg-faint">v{version}</span>
              <LocaleSwitcher />
            </div>
          </SheetContent>
        </Sheet>
        <p className="truncate font-semibold text-fg">{branding.panelName}</p>
      </header>

      <main
        className={cn(
          "min-w-0 transition-[padding] duration-200",
          collapsed ? "lg:pl-(--sidebar-width-collapsed)" : "lg:pl-(--sidebar-width)",
        )}
      >
        <div className="mx-auto w-full max-w-[1120px] px-4 pt-6 pb-20 sm:px-6 lg:px-8 lg:pt-8">
          {children}
        </div>
      </main>
    </div>
  );
}
