import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/**
 * Liste "Bezeichnung – Wert" mit Haarlinien, z. B. für Detailkarten. Richtet sich nach der Breite der Karte,
 * nicht des Fensters: In schmalen Spalten steht die Bezeichnung über dem Wert, ab 28rem daneben.
 */
export function DescriptionList({
  items,
  className,
}: {
  items: { label: ReactNode; value: ReactNode; key: string }[];
  className?: string;
}) {
  return (
    <dl className={cn("@container divide-y divide-line", className)}>
      {items.map((item) => (
        <div
          key={item.key}
          className="grid grid-cols-1 gap-0.5 px-4.5 py-3 @md:grid-cols-[minmax(8rem,200px)_1fr] @md:gap-4"
        >
          <dt className="text-sm text-fg-faint">{item.label}</dt>
          <dd className="min-w-0 text-sm break-words text-fg">{item.value}</dd>
        </div>
      ))}
    </dl>
  );
}
