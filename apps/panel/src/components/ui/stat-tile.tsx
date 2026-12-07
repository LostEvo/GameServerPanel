import type { ComponentType, ReactNode, SVGProps } from "react";
import { cn } from "@/lib/utils";
import { Card } from "./card";

/** Kennzahl-Kachel: Label mit Symbol, großer Wert, optionale Zusatzzeile. */
export function StatTile({
  label,
  value,
  sub,
  icon: Icon,
  aside,
  className,
}: {
  label: ReactNode;
  value: ReactNode;
  sub?: ReactNode;
  icon?: ComponentType<SVGProps<SVGSVGElement>>;
  aside?: ReactNode;
  className?: string;
}) {
  return (
    <Card className={cn("px-4.5 py-4", className)}>
      <div className="flex items-center justify-between gap-2">
        <p className="flex items-center gap-2 text-sm text-fg-faint">
          {Icon ? <Icon className="size-4" aria-hidden /> : null}
          {label}
        </p>
        {aside}
      </div>
      <p className="mt-1.5 text-2xl font-semibold tracking-[-0.02em] text-fg">{value}</p>
      {sub ? <p className="mt-0.5 text-sm text-fg-faint">{sub}</p> : null}
    </Card>
  );
}
