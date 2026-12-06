import type { ComponentType, ReactNode, SVGProps } from "react";
import { cn } from "@/lib/utils";

export function EmptyState({
  icon: Icon,
  title,
  description,
  action,
  className,
}: {
  icon: ComponentType<SVGProps<SVGSVGElement>>;
  title: ReactNode;
  description?: ReactNode;
  action?: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("flex flex-col items-center justify-center gap-3 px-6 py-12 text-center", className)}>
      <div className="flex size-10 items-center justify-center rounded-lg border border-line-strong bg-surface text-fg-faint">
        <Icon className="size-5" aria-hidden />
      </div>
      <div className="space-y-1">
        <p className="font-medium text-fg">{title}</p>
        {description ? <p className="max-w-sm text-sm text-fg-faint">{description}</p> : null}
      </div>
      {action}
    </div>
  );
}
