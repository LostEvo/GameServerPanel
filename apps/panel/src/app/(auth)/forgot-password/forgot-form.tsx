"use client";

import { useActionState } from "react";
import { useTranslations } from "next-intl";
import { Field, fieldAria } from "@/components/form/field";
import { FormStatus, fieldError } from "@/components/form/form-status";
import { SubmitButton } from "@/components/form/submit-button";
import { Input } from "@/components/ui/input";
import { idleState } from "@/lib/action-state";
import { forgotPasswordAction } from "../actions";
import { ActionForm } from "@/components/form/action-form";

export function ForgotForm() {
  const t = useTranslations("auth.forgot");
  const [state, action] = useActionState(forgotPasswordAction, idleState);
  const error = fieldError(state, "email");
  if (state.status === "success") {
    return <FormStatus state={state} />;
  }
  return (
    <ActionForm action={action} className="grid gap-4">
      <FormStatus state={state} />
      <Field name="email" label={t("email")} error={error}>
        <Input {...fieldAria("email", error)} type="email" autoComplete="email" autoFocus required />
      </Field>
      <SubmitButton className="w-full">{t("submit")}</SubmitButton>
    </ActionForm>
  );
}
