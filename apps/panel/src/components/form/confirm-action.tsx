"use client";

import { useActionState, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { idleState, type ActionState } from "@/lib/action-state";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { SubmitButton } from "./submit-button";
import { ActionForm } from "./action-form";

/**
 * Knopf mit Sicherheitsabfrage, der eine Server Action ausführt. Ergebnisse erscheinen als Toast;
 * `children` kann zusätzliche Felder (z. B. TOTP-Code) im Dialog enthalten.
 */
export function ConfirmAction({
  action,
  trigger,
  title,
  description,
  confirmLabel,
  cancelLabel,
  destructive = false,
  hidden,
  children,
}: {
  action: (state: ActionState, formData: FormData) => Promise<ActionState>;
  trigger: ReactNode;
  title: string;
  description: ReactNode;
  confirmLabel: string;
  cancelLabel: string;
  destructive?: boolean;
  hidden?: Record<string, string>;
  children?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [, formAction] = useActionState(async (previous: ActionState, formData: FormData) => {
    const result = await action(previous, formData);
    if (result.status === "success") {
      setOpen(false);
      if (result.message) {
        toast.success(result.message);
      }
    } else if (result.status === "error" && result.message) {
      toast.error(result.message);
    }
    return result;
  }, idleState);

  return (
    <AlertDialog open={open} onOpenChange={setOpen}>
      <AlertDialogTrigger asChild>{trigger}</AlertDialogTrigger>
      <AlertDialogContent>
        <ActionForm action={formAction} className="grid gap-4">
          <AlertDialogHeader>
            <AlertDialogTitle>{title}</AlertDialogTitle>
            <AlertDialogDescription>{description}</AlertDialogDescription>
          </AlertDialogHeader>
          {hidden
            ? Object.entries(hidden).map(([name, value]) => (
                <input key={name} type="hidden" name={name} value={value} />
              ))
            : null}
          {children}
          <AlertDialogFooter>
            <AlertDialogCancel type="button">{cancelLabel}</AlertDialogCancel>
            <SubmitButton variant={destructive ? "danger" : "primary"}>{confirmLabel}</SubmitButton>
          </AlertDialogFooter>
        </ActionForm>
      </AlertDialogContent>
    </AlertDialog>
  );
}
