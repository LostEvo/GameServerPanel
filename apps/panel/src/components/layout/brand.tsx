import { cn } from "@/lib/utils";

export function Brand({
  name,
  logoUrl,
  subtitle,
  collapsed = false,
}: {
  name: string;
  logoUrl: string | null;
  subtitle: string;
  collapsed?: boolean;
}) {
  return (
    <div className={cn("flex items-center gap-2.5 px-4.5 pt-4.5 pb-3.5", collapsed && "justify-center px-0")}>
      {/* Eigenes Logo aus den Einstellungen (beliebige Domain, daher kein next/image), sonst das Caracal-Emblem */}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={logoUrl ?? "/caracal-mark.png"}
        alt=""
        className="size-7 shrink-0 rounded-md object-contain"
      />
      <div className={cn("min-w-0 leading-tight", collapsed && "sr-only")}>
        <p className="truncate font-semibold text-fg">{name}</p>
        <p className="truncate text-[11.5px] font-medium text-fg-faint">{subtitle}</p>
      </div>
    </div>
  );
}
