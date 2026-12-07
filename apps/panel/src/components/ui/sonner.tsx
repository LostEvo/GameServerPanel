"use client";

import type { ComponentProps } from "react";
import { Toaster as Sonner } from "sonner";

export function Toaster(props: ComponentProps<typeof Sonner>) {
  return (
    <Sonner
      theme="dark"
      position="bottom-right"
      toastOptions={{
        classNames: {
          toast:
            "!rounded-lg !border !border-line-strong !bg-overlay !text-fg !shadow-menu !font-sans !text-sm",
          description: "!text-fg-muted",
          success: "[&_[data-icon]]:!text-positive",
          error: "[&_[data-icon]]:!text-negative",
          warning: "[&_[data-icon]]:!text-warning",
          info: "[&_[data-icon]]:!text-info",
        },
      }}
      {...props}
    />
  );
}
