"use client";

import { createContext, useContext, useTransition, type ComponentProps } from "react";

const PendingContext = createContext(false);

/** true, solange die Action des umgebenden <ActionForm> läuft. */
export function useActionPending(): boolean {
  return useContext(PendingContext);
}

/**
 * Formular für Actions aus useActionState. Anders als `<form action>` setzt React die Felder danach nicht zurück,
 * sodass Eingaben bei Validierungsfehlern erhalten bleiben. Zurücksetzen nach Erfolg erledigt die jeweilige Komponente.
 */
export function ActionForm({
  action,
  children,
  ...props
}: Omit<ComponentProps<"form">, "action" | "onSubmit"> & { action: (formData: FormData) => void }) {
  const [pending, startTransition] = useTransition();
  return (
    <PendingContext value={pending}>
      <form
        {...props}
        onSubmit={(event) => {
          event.preventDefault();
          const submitter = event.nativeEvent instanceof SubmitEvent ? event.nativeEvent.submitter : null;
          const formData = new FormData(event.currentTarget, submitter);
          startTransition(() => {
            action(formData);
          });
        }}
      >
        {children}
      </form>
    </PendingContext>
  );
}
