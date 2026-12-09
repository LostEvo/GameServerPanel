"use client";

import Link from "next/link";
import type { Route } from "next";
import { usePathname } from "next/navigation";
import { cn } from "@/lib/utils";

/** Segmentierte Tab-Leiste aus Links (Unterseiten statt clientseitiger Tabs); bricht bei Platzmangel um. */
export function TabNav({
  items,
  className,
}: {
  /** prefix: auch Unterseiten (href/…) markieren den Tab als aktiv */
  items: { href: Route; label: string; prefix?: boolean }[];
  className?: string;
}) {
  const pathname = usePathname();
  return (
    <nav className={cn("mb-6", className)}>
      <div className="inline-flex max-w-full flex-wrap items-center gap-0.5 rounded-md border border-line bg-sunken p-0.5">
        {items.map((item) => {
          const active =
            pathname === item.href || (item.prefix === true && pathname.startsWith(`${item.href}/`));
          return (
            <Link
              key={item.href}
              href={item.href}
              aria-current={active ? "page" : undefined}
              className={cn(
                "inline-flex h-8 items-center rounded-[5px] px-3 text-sm font-medium whitespace-nowrap transition",
                active ? "bg-surface-hover text-fg" : "text-fg-muted hover:text-fg",
              )}
            >
              {item.label}
            </Link>
          );
        })}
      </div>
    </nav>
  );
}
