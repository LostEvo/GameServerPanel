"use client";

import { useActionState } from "react";
import { SendIcon } from "lucide-react";
import { toast } from "sonner";
import { ActionForm } from "@/components/form/action-form";
import { SubmitButton } from "@/components/form/submit-button";
import { idleState, type ActionState } from "@/lib/action-state";

/** Schickt eine Testnachricht und zeigt das Ergebnis als Toast. */
export function TestNotificationButton({
  action,
  hidden,
  label,
}: {
  action: (state: ActionState, formData: FormData) => Promise<ActionState>;
  hidden: Record<string, string>;
  label: string;
}) {
  const [, formAction] = useActionState(async (previous: ActionState, formData: FormData) => {
    const result = await action(previous, formData);
    if (result.status === "success" && result.message) {
      toast.success(result.message);
    } else if (result.status === "error" && result.message) {
      toast.error(result.message);
    }
    return result;
  }, idleState);
  return (
    <ActionForm action={formAction}>
      {Object.entries(hidden).map(([name, value]) => (
        <input key={name} type="hidden" name={name} value={value} />
      ))}
      <SubmitButton variant="secondary">
        <SendIcon />
        {label}
      </SubmitButton>
    </ActionForm>
  );
}
