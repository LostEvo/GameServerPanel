import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
import { Label } from "@/components/ui/label";

/** Formularfeld mit Label, Hinweis und Fehlermeldung. Das Eingabeelement bekommt `id={name}`. */
export function Field({
  name,
  label,
  hint,
  error,
  children,
  className,
}: {
  name: string;
  label: ReactNode;
  hint?: ReactNode;
  error?: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("space-y-1.5", className)}>
      <Label htmlFor={name} className="flex">
        {label}
      </Label>
      {children}
      {error ? (
        <p id={`${name}-error`} className="text-xs text-negative">
          {error}
        </p>
      ) : hint ? (
        <p id={`${name}-hint`} className="text-xs text-fg-faint">
          {hint}
        </p>
      ) : null}
    </div>
  );
}

/** ARIA-Attribute für ein Eingabeelement passend zu <Field>. */
export function fieldAria(name: string, error: string | undefined, hasHint = false) {
  return {
    id: name,
    name,
    "aria-invalid": error ? true : undefined,
    "aria-describedby": error ? `${name}-error` : hasHint ? `${name}-hint` : undefined,
  } as const;
}
