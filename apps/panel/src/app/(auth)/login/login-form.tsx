"use client";

import Link from "next/link";
import { useActionState } from "react";
import { useTranslations } from "next-intl";
import { Field, fieldAria } from "@/components/form/field";
import { FormStatus, fieldError } from "@/components/form/form-status";
import { SubmitButton } from "@/components/form/submit-button";
import { Input } from "@/components/ui/input";
import { idleState } from "@/lib/action-state";
import { loginAction } from "../actions";
import { ActionForm } from "@/components/form/action-form";

export function LoginForm({ next }: { next: string }) {
  const t = useTranslations("auth.login");
  const [state, action] = useActionState(loginAction, idleState);
  const identifierError = fieldError(state, "identifier");
  const passwordError = fieldError(state, "password");
  return (
    <ActionForm action={action} className="grid gap-4">
      <input type="hidden" name="next" value={next} />
      <FormStatus state={state} />
      <Field name="identifier" label={t("identifier")} error={identifierError}>
        <Input {...fieldAria("identifier", identifierError)} autoComplete="username" autoFocus required />
      </Field>
      <Field
        name="password"
        label={
          <span className="flex w-full items-center justify-between">
            {t("password")}
            <Link href="/forgot-password" className="text-xs font-normal text-accent hover:underline">
              {t("forgot")}
            </Link>
          </span>
        }
        error={passwordError}
      >
        <Input
          {...fieldAria("password", passwordError)}
          type="password"
          autoComplete="current-password"
          required
        />
      </Field>
      <SubmitButton className="w-full">{t("submit")}</SubmitButton>
    </ActionForm>
  );
}
