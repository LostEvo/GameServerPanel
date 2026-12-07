"use client";

import { useActionState, useEffect, useRef } from "react";
import { useTranslations } from "next-intl";
import { PASSWORD_MIN_LENGTH } from "@gsp/shared";
import { Field, fieldAria } from "@/components/form/field";
import { FormStatus, fieldError } from "@/components/form/form-status";
import { SubmitButton } from "@/components/form/submit-button";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { idleState } from "@/lib/action-state";
import { changePasswordAction } from "../actions";
import { ActionForm } from "@/components/form/action-form";

export function PasswordForm({ hasPassword }: { hasPassword: boolean }) {
  const t = useTranslations("account.password");
  const [state, action] = useActionState(changePasswordAction, idleState);
  const formRef = useRef<HTMLFormElement>(null);
  const currentError = fieldError(state, "currentPassword");
  const newError = fieldError(state, "newPassword");
  const confirmError = fieldError(state, "passwordConfirm");

  useEffect(() => {
    if (state.status === "success") {
      formRef.current?.reset();
    }
  }, [state]);

  return (
    <Card>
      <ActionForm ref={formRef} action={action}>
        <CardHeader>
          <div className="space-y-0.5">
            <CardTitle>{hasPassword ? t("titleChange") : t("titleSet")}</CardTitle>
            <CardDescription>{hasPassword ? t("descriptionChange") : t("descriptionSet")}</CardDescription>
          </div>
        </CardHeader>
        <CardContent className="grid gap-4 sm:grid-cols-2">
          <FormStatus state={state} className="sm:col-span-2" />
          {hasPassword ? (
            <Field name="currentPassword" label={t("current")} error={currentError} className="sm:col-span-2">
              <Input
                {...fieldAria("currentPassword", currentError)}
                type="password"
                autoComplete="current-password"
                required
                className="sm:max-w-[calc(50%-0.5rem)]"
              />
            </Field>
          ) : null}
          <Field
            name="newPassword"
            label={t("new")}
            hint={t("newHint", { min: PASSWORD_MIN_LENGTH })}
            error={newError}
          >
            <Input
              {...fieldAria("newPassword", newError, true)}
              type="password"
              autoComplete="new-password"
              minLength={PASSWORD_MIN_LENGTH}
              required
            />
          </Field>
          <Field name="passwordConfirm" label={t("confirm")} error={confirmError}>
            <Input
              {...fieldAria("passwordConfirm", confirmError)}
              type="password"
              autoComplete="new-password"
              required
            />
          </Field>
        </CardContent>
        <CardFooter>
          <SubmitButton>{hasPassword ? t("submitChange") : t("submitSet")}</SubmitButton>
        </CardFooter>
      </ActionForm>
    </Card>
  );
}
