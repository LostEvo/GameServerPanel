import type { ActionState } from "@/lib/action-state";
import { Notice } from "@/components/ui/notice";

/** Gesamtmeldung einer Action über bzw. unter dem Formular. */
export function FormStatus<T>({ state, className }: { state: ActionState<T>; className?: string }) {
  if (state.status === "idle" || !state.message) {
    return null;
  }
  return (
    <Notice
      tone={state.status === "success" ? "positive" : "negative"}
      title={state.message}
      className={className}
    />
  );
}

export function fieldError<T>(state: ActionState<T>, field: string): string | undefined {
  return state.status === "error" ? state.fieldErrors?.[field] : undefined;
}
