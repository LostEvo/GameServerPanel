"use client";

import { useActionState } from "react";
import { useTranslations } from "next-intl";
import { FormStatus } from "@/components/form/form-status";
import { SubmitButton } from "@/components/form/submit-button";
import { idleState } from "@/lib/action-state";
import { resendVerificationAction } from "../actions";
import { ActionForm } from "@/components/form/action-form";

export function ResendForm() {
  const t = useTranslations("auth.verify");
  const [state, action] = useActionState(resendVerificationAction, idleState);
  return (
    <ActionForm action={action} className="grid gap-4">
      <FormStatus state={state} />
      <SubmitButton variant="secondary" className="w-full">
        {t("resend")}
      </SubmitButton>
    </ActionForm>
  );
}
