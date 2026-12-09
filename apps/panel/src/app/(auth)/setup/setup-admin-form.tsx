"use client";

import { useActionState } from "react";
import { useTranslations } from "next-intl";
import { PASSWORD_MIN_LENGTH } from "@gsp/shared";
import { ActionForm } from "@/components/form/action-form";
import { Field, fieldAria } from "@/components/form/field";
import { FormStatus, fieldError } from "@/components/form/form-status";
import { SubmitButton } from "@/components/form/submit-button";
import { Input } from "@/components/ui/input";
import { idleState } from "@/lib/action-state";
import { setupAdminAction } from "./actions";

export function SetupAdminForm({ needsCode, panelName }: { needsCode: boolean; panelName: string }) {
  const t = useTranslations("setup");
  const tr = useTranslations("auth.register");
  const [state, action] = useActionState(setupAdminAction, idleState);
  const err = (name: string) => fieldError(state, name);
  return (
    <ActionForm action={action} className="grid gap-4">
      <FormStatus state={state} />
      {needsCode ? (
        <Field name="setupCode" label={t("setupCode")} hint={t("setupCodeHint")} error={err("setupCode")}>
          <Input
            {...fieldAria("setupCode", err("setupCode"), true)}
            autoComplete="off"
            spellCheck={false}
            required
            maxLength={64}
            className="font-mono"
          />
        </Field>
      ) : null}
      <Field name="panelName" label={t("panelName")} hint={t("panelNameHint")} error={err("panelName")}>
        <Input
          {...fieldAria("panelName", err("panelName"), true)}
          defaultValue={panelName}
          required
          maxLength={64}
        />
      </Field>
      <Field name="username" label={tr("username")} hint={tr("usernameHint")} error={err("username")}>
        <Input
          {...fieldAria("username", err("username"), true)}
          autoComplete="username"
          required
          minLength={3}
          maxLength={32}
        />
      </Field>
      <Field name="email" label={tr("email")} error={err("email")}>
        <Input {...fieldAria("email", err("email"))} type="email" autoComplete="email" required />
      </Field>
      <Field
        name="password"
        label={tr("password")}
        hint={tr("passwordHint", { min: PASSWORD_MIN_LENGTH })}
        error={err("password")}
      >
        <Input
          {...fieldAria("password", err("password"), true)}
          type="password"
          autoComplete="new-password"
          required
          minLength={PASSWORD_MIN_LENGTH}
        />
      </Field>
      <Field name="passwordConfirm" label={tr("passwordConfirm")} error={err("passwordConfirm")}>
        <Input
          {...fieldAria("passwordConfirm", err("passwordConfirm"))}
          type="password"
          autoComplete="new-password"
          required
        />
      </Field>
      <SubmitButton className="w-full">{t("createAdmin")}</SubmitButton>
    </ActionForm>
  );
}
