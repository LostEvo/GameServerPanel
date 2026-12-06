import { brandInitials } from "@/lib/brand";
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
      {logoUrl ? (
        // Logo-URL ist frei konfigurierbar (beliebige Domain), daher kein next/image.
        // eslint-disable-next-line @next/next/no-img-element
        <img src={logoUrl} alt="" className="size-7 shrink-0 rounded-md object-contain" />
      ) : (
        <span
          aria-hidden
          className="flex size-7 shrink-0 items-center justify-center rounded-md bg-accent-fill text-[13px] font-bold text-accent-fg shadow-[inset_0_0_0_1px_rgb(255_255_255/0.12)]"
        >
          {brandInitials(name)}
        </span>
      )}
      <div className={cn("min-w-0 leading-tight", collapsed && "sr-only")}>
        <p className="truncate font-semibold text-fg">{name}</p>
        <p className="truncate text-[11.5px] font-medium text-fg-faint">{subtitle}</p>
      </div>
    </div>
  );
}
