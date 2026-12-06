import type { ComponentProps } from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@/lib/utils";

const dotVariants = cva("inline-block size-2 shrink-0 rounded-full", {
  variants: {
    tone: {
      positive: "bg-positive shadow-[0_0_0_3px] shadow-positive/15",
      negative: "bg-negative shadow-[0_0_0_3px] shadow-negative/15",
      warning: "bg-warning shadow-[0_0_0_3px] shadow-warning/15",
      info: "bg-info shadow-[0_0_0_3px] shadow-info/15",
      neutral: "bg-fg-faint",
    },
    pulse: { true: "animate-pulse", false: "" },
  },
  defaultVariants: { tone: "neutral", pulse: false },
});

export function StatusDot({
  className,
  tone,
  pulse,
  label,
  ...props
}: ComponentProps<"span"> & VariantProps<typeof dotVariants> & { label?: string }) {
  return (
    <span
      role={label ? "img" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      className={cn(dotVariants({ tone, pulse }), className)}
      {...props}
    />
  );
}
