"use client";

import type { ReactNode } from "react";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";

/** Einstellungszeile mit Schalter; der Wert geht als "on" mit dem Formular. */
export function ToggleRow({
  name,
  label,
  description,
  defaultChecked,
  disabled,
  error,
}: {
  name: string;
  label: string;
  description: ReactNode;
  defaultChecked: boolean;
  disabled?: boolean;
  error?: string;
}) {
  return (
    <div className="flex items-start justify-between gap-4 py-3.5 first:pt-0 last:pb-0">
      <div className="space-y-0.5">
        <Label htmlFor={name}>{label}</Label>
        <p className="text-xs text-fg-faint">{description}</p>
        {error ? (
          <p id={`${name}-error`} className="text-xs text-negative">
            {error}
          </p>
        ) : null}
      </div>
      <Switch
        id={name}
        name={name}
        value="on"
        defaultChecked={defaultChecked}
        disabled={disabled}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? `${name}-error` : undefined}
      />
    </div>
  );
}
