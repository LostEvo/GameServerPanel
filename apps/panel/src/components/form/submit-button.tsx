"use client";

import { useFormStatus } from "react-dom";
import { LoaderCircleIcon } from "lucide-react";
import { Button, type ButtonProps } from "@/components/ui/button";
import { useActionPending } from "./action-form";

/** Absende-Knopf, der sich während der Server Action sperrt und einen Ladeindikator zeigt. */
export function SubmitButton({ children, disabled, variant = "primary", ...props }: ButtonProps) {
  const status = useFormStatus();
  const actionPending = useActionPending();
  const pending = status.pending || actionPending;
  return (
    <Button type="submit" variant={variant} disabled={pending || disabled} aria-busy={pending} {...props}>
      {pending ? <LoaderCircleIcon className="animate-spin" /> : null}
      {children}
    </Button>
  );
}
