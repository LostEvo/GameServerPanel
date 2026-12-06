"use client";

import { useActionState, useState } from "react";
import { useTranslations } from "next-intl";
import { Field, fieldAria } from "@/components/form/field";
import { FormStatus, fieldError } from "@/components/form/form-status";
import { SubmitButton } from "@/components/form/submit-button";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { idleState } from "@/lib/action-state";
import { twoFactorAction } from "../../actions";
import { ActionForm } from "@/components/form/action-form";

export function TwoFactorForm({ next }: { next: string }) {
  const t = useTranslations("auth.twoFactor");
  const [state, action] = useActionState(twoFactorAction, idleState);
  const [recovery, setRecovery] = useState(false);
  const error = fieldError(state, "code");
  return (
    <ActionForm action={action} className="grid gap-4">
      <input type="hidden" name="next" value={next} />
      <FormStatus state={state} />
      <Field
        name="code"
        label={recovery ? t("recoveryLabel") : t("codeLabel")}
        error={error}
        hint={recovery ? t("recoveryHint") : t("codeHint")}
      >
        <Input
          key={recovery ? "recovery" : "totp"}
          {...fieldAria("code", error, true)}
          autoComplete="one-time-code"
          inputMode={recovery ? "text" : "numeric"}
          pattern={recovery ? undefined : "[0-9 ]{6,7}"}
          maxLength={recovery ? 16 : 7}
          className="font-mono tracking-widest"
          autoFocus
          required
        />
      </Field>
      <SubmitButton className="w-full">{t("submit")}</SubmitButton>
      <Button
        variant="link"
        className="justify-self-center text-sm"
        onClick={() => {
          setRecovery((value) => !value);
        }}
      >
        {recovery ? t("useApp") : t("useRecovery")}
      </Button>
    </ActionForm>
  );
}
