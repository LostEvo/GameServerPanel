import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/** Zweispaltige Liste "Bezeichnung – Wert" mit Haarlinien, z. B. für Detailkarten. */
export function DescriptionList({
  items,
  className,
}: {
  items: { label: ReactNode; value: ReactNode; key: string }[];
  className?: string;
}) {
  return (
    <dl className={cn("divide-y divide-line", className)}>
      {items.map((item) => (
        <div key={item.key} className="grid grid-cols-1 gap-1 px-4.5 py-3 sm:grid-cols-[200px_1fr] sm:gap-4">
          <dt className="text-sm text-fg-faint">{item.label}</dt>
          <dd className="min-w-0 text-sm break-words text-fg">{item.value}</dd>
        </div>
      ))}
    </dl>
  );
}
