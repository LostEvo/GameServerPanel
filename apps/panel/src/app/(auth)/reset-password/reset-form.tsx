"use client";

import { useActionState } from "react";
import { useTranslations } from "next-intl";
import { PASSWORD_MIN_LENGTH } from "@gsp/shared";
import { Field, fieldAria } from "@/components/form/field";
import { FormStatus, fieldError } from "@/components/form/form-status";
import { SubmitButton } from "@/components/form/submit-button";
import { Input } from "@/components/ui/input";
import { idleState } from "@/lib/action-state";
import { resetPasswordAction } from "../actions";
import { ActionForm } from "@/components/form/action-form";

export function ResetForm({ token }: { token: string }) {
  const t = useTranslations("auth.reset");
  const [state, action] = useActionState(resetPasswordAction, idleState);
  const errors = {
    password: fieldError(state, "password"),
    passwordConfirm: fieldError(state, "passwordConfirm"),
  };
  return (
    <ActionForm action={action} className="grid gap-4">
      <input type="hidden" name="token" value={token} />
      <FormStatus state={state} />
      <Field
        name="password"
        label={t("password")}
        hint={t("passwordHint", { min: PASSWORD_MIN_LENGTH })}
        error={errors.password}
      >
        <Input
          {...fieldAria("password", errors.password, true)}
          type="password"
          autoComplete="new-password"
          autoFocus
          required
          minLength={PASSWORD_MIN_LENGTH}
        />
      </Field>
      <Field name="passwordConfirm" label={t("passwordConfirm")} error={errors.passwordConfirm}>
        <Input
          {...fieldAria("passwordConfirm", errors.passwordConfirm)}
          type="password"
          autoComplete="new-password"
          required
        />
      </Field>
      <SubmitButton className="w-full">{t("submit")}</SubmitButton>
    </ActionForm>
  );
}
