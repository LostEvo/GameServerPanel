"use client";

import { useActionState } from "react";
import { useTranslations } from "next-intl";
import { PASSWORD_MIN_LENGTH } from "@gsp/shared";
import { Field, fieldAria } from "@/components/form/field";
import { FormStatus, fieldError } from "@/components/form/form-status";
import { SubmitButton } from "@/components/form/submit-button";
import { Input } from "@/components/ui/input";
import { idleState } from "@/lib/action-state";
import { registerAction } from "../actions";
import { ActionForm } from "@/components/form/action-form";

export function RegisterForm({ invite, lockedEmail }: { invite: string | null; lockedEmail: string | null }) {
  const t = useTranslations("auth.register");
  const [state, action] = useActionState(registerAction, idleState);
  const errors = {
    username: fieldError(state, "username"),
    email: fieldError(state, "email"),
    password: fieldError(state, "password"),
    passwordConfirm: fieldError(state, "passwordConfirm"),
  };
  return (
    <ActionForm action={action} className="grid gap-4">
      {invite ? <input type="hidden" name="invite" value={invite} /> : null}
      <FormStatus state={state} />
      <Field name="username" label={t("username")} hint={t("usernameHint")} error={errors.username}>
        <Input
          {...fieldAria("username", errors.username, true)}
          autoComplete="username"
          required
          minLength={3}
          maxLength={32}
        />
      </Field>
      <Field name="email" label={t("email")} error={errors.email}>
        <Input
          {...fieldAria("email", errors.email)}
          type="email"
          autoComplete="email"
          required
          defaultValue={lockedEmail ?? undefined}
          readOnly={lockedEmail !== null}
        />
      </Field>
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
