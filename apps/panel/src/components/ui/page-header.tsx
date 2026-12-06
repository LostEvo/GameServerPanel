import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/** Seitentitel mit optionalen Brotkrumen und Aktionen rechts. Keine Kicker-Zeile über dem Titel. */
export function PageHeader({
  title,
  description,
  breadcrumbs,
  actions,
  className,
}: {
  title: ReactNode;
  description?: ReactNode;
  breadcrumbs?: ReactNode;
  actions?: ReactNode;
  className?: string;
}) {
  return (
    <header className={cn("mb-6 flex flex-wrap items-end justify-between gap-4", className)}>
      <div className="min-w-0 space-y-1">
        {breadcrumbs ? (
          <nav className="mb-2 flex items-center gap-1.5 text-sm text-fg-faint">{breadcrumbs}</nav>
        ) : null}
        <h1 className="text-xl text-fg md:text-[24px] md:leading-8">{title}</h1>
        {description ? <p className="text-fg-muted">{description}</p> : null}
      </div>
      {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
    </header>
  );
}
