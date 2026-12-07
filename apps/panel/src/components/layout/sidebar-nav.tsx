"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useTranslations } from "next-intl";
import { cn } from "@/lib/utils";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { NAV_SECTIONS, isNavItemActive } from "./nav-config";

export function SidebarNav({
  collapsed,
  visibleItemIds,
  onNavigate,
}: {
  collapsed: boolean;
  visibleItemIds: readonly string[];
  onNavigate?: () => void;
}) {
  const pathname = usePathname();
  const t = useTranslations("nav");
  const visible = new Set(visibleItemIds);

  return (
    <nav className="flex-1 overflow-y-auto px-2.5 py-1.5" aria-label={t("label")}>
      {NAV_SECTIONS.map((section) => {
        const items = section.items.filter((item) => visible.has(item.id));
        if (items.length === 0) {
          return null;
        }
        return (
          <div key={section.id} className="mb-2">
            {collapsed ? (
              <div className="mx-2.5 my-3 h-px bg-line" aria-hidden />
            ) : (
              <p className="px-2.5 pt-3.5 pb-1.5 text-2xs font-semibold tracking-[0.06em] text-fg-faint uppercase">
                {t(`sections.${section.labelKey}`)}
              </p>
            )}
            <ul className="space-y-0.5">
              {items.map((item) => {
                const active = isNavItemActive(item, pathname);
                const label = t(`items.${item.labelKey}`);
                const link = (
                  <Link
                    href={item.href}
                    onClick={onNavigate}
                    aria-current={active ? "page" : undefined}
                    className={cn(
                      "group flex h-9 items-center gap-2.5 rounded-md px-2.5 text-sm font-medium transition",
                      active ? "bg-surface-hover text-fg" : "text-fg-muted hover:bg-surface hover:text-fg",
                      collapsed && "justify-center px-0",
                    )}
                  >
                    <item.icon
                      className={cn(
                        "size-4 shrink-0 transition",
                        active ? "text-accent" : "text-fg-faint group-hover:text-fg-muted",
                      )}
                      aria-hidden
                    />
                    <span className={cn("truncate", collapsed && "sr-only")}>{label}</span>
                  </Link>
                );
                return (
                  <li key={item.id}>
                    {collapsed ? (
                      <Tooltip>
                        <TooltipTrigger asChild>{link}</TooltipTrigger>
                        <TooltipContent side="right">{label}</TooltipContent>
                      </Tooltip>
                    ) : (
                      link
                    )}
                  </li>
                );
              })}
            </ul>
          </div>
        );
      })}
    </nav>
  );
}
