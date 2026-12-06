"use client";

import Link from "next/link";
import { useActionState } from "react";
import { useTranslations } from "next-intl";
import { FormStatus } from "@/components/form/form-status";
import { SubmitButton } from "@/components/form/submit-button";
import { Button } from "@/components/ui/button";
import { idleState } from "@/lib/action-state";
import { confirmEmailAction } from "../../actions";
import { ActionForm } from "@/components/form/action-form";

/** Bestätigung per Knopfdruck statt beim Öffnen des Links, damit Link-Vorschauen in Mailprogrammen das Token nicht verbrauchen. */
export function ConfirmForm({ token }: { token: string }) {
  const t = useTranslations("auth.verify");
  const [state, action] = useActionState(confirmEmailAction, idleState);
  if (state.status === "success") {
    return (
      <div className="grid gap-4">
        <FormStatus state={state} />
        <Button asChild variant="primary">
          <Link href="/">{t("continue")}</Link>
        </Button>
      </div>
    );
  }
  return (
    <ActionForm action={action} className="grid gap-4">
      <input type="hidden" name="token" value={token} />
      <FormStatus state={state} />
      <SubmitButton className="w-full">{t("confirm")}</SubmitButton>
    </ActionForm>
  );
}
