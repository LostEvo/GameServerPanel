import type { ComponentProps, ReactNode } from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { CircleAlertIcon, CircleCheckIcon, InfoIcon, TriangleAlertIcon } from "lucide-react";
import { cn } from "@/lib/utils";

/** Hinweisbox: Symbol in Statusfarbe, Rand und 6 % Füllung in derselben Farbe, ohne Seitenstreifen. */
const noticeVariants = cva("flex gap-3 rounded-lg border px-4 py-3 text-sm", {
  variants: {
    tone: {
      info: "border-info/30 bg-info/6 [&>svg]:text-info",
      positive: "border-positive/30 bg-positive/6 [&>svg]:text-positive",
      warning: "border-warning/30 bg-warning/6 [&>svg]:text-warning",
      negative: "border-negative/30 bg-negative/6 [&>svg]:text-negative",
    },
  },
  defaultVariants: { tone: "info" },
});

const icons = {
  info: InfoIcon,
  positive: CircleCheckIcon,
  warning: TriangleAlertIcon,
  negative: CircleAlertIcon,
} as const;

export function Notice({
  className,
  tone = "info",
  title,
  children,
  ...props
}: Omit<ComponentProps<"div">, "title"> & VariantProps<typeof noticeVariants> & { title?: ReactNode }) {
  const Icon = icons[tone ?? "info"];
  return (
    <div
      role={tone === "negative" ? "alert" : "status"}
      className={cn(noticeVariants({ tone }), className)}
      {...props}
    >
      <Icon className="mt-0.5 size-4 shrink-0" aria-hidden />
      <div className="min-w-0 flex-1 space-y-0.5">
        {title ? <p className="font-medium text-fg">{title}</p> : null}
        {children ? <div className="text-fg-muted">{children}</div> : null}
      </div>
    </div>
  );
}
