"use client";

import type { ComponentProps } from "react";
import { Progress as ProgressPrimitive } from "radix-ui";
import { cn } from "@/lib/utils";

/** Fortschritt bzw. Auslastung; ab `warnAt` gelb, ab `dangerAt` rot (Prozent). */
export function Progress({
  className,
  value,
  warnAt = 80,
  dangerAt = 95,
  ...props
}: ComponentProps<typeof ProgressPrimitive.Root> & { value: number; warnAt?: number; dangerAt?: number }) {
  const clamped = Math.min(100, Math.max(0, value));
  const tone = clamped >= dangerAt ? "bg-negative" : clamped >= warnAt ? "bg-warning" : "bg-accent-fill";
  return (
    <ProgressPrimitive.Root
      data-slot="progress"
      value={clamped}
      className={cn("relative h-1.5 w-full overflow-hidden rounded-full bg-surface-hover", className)}
      {...props}
    >
      <ProgressPrimitive.Indicator
        className={cn("h-full transition-[width] duration-300", tone)}
        style={{ width: `${clamped}%` }}
      />
    </ProgressPrimitive.Root>
  );
}
