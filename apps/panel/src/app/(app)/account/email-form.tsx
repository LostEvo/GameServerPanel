"use client";

import { useActionState } from "react";
import { useTranslations } from "next-intl";
import { Field, fieldAria } from "@/components/form/field";
import { FormStatus, fieldError } from "@/components/form/form-status";
import { SubmitButton } from "@/components/form/submit-button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { idleState } from "@/lib/action-state";
import { changeEmailAction } from "./actions";
import { ActionForm } from "@/components/form/action-form";

export function EmailForm({
  email,
  verified,
  needsPassword,
  mailEnabled,
}: {
  email: string;
  verified: boolean;
  needsPassword: boolean;
  mailEnabled: boolean;
}) {
  const t = useTranslations("account.email");
  const [state, action] = useActionState(changeEmailAction, idleState);
  const emailError = fieldError(state, "email");
  const passwordError = fieldError(state, "password");
  return (
    <Card>
      <ActionForm action={action}>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            {t("title")}
            <Badge tone={verified ? "positive" : "warning"}>
              {verified ? t("verified") : t("unverified")}
            </Badge>
          </CardTitle>
          <CardDescription>{mailEnabled ? t("descriptionMail") : t("descriptionNoMail")}</CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4 sm:grid-cols-2">
          <FormStatus state={state} className="sm:col-span-2" />
          <Field name="email" label={t("email")} error={emailError}>
            <Input
              {...fieldAria("email", emailError)}
              type="email"
              defaultValue={email}
              autoComplete="email"
              required
            />
          </Field>
          {needsPassword ? (
            <Field name="password" label={t("password")} hint={t("passwordHint")} error={passwordError}>
              <Input
                {...fieldAria("password", passwordError, true)}
                type="password"
                autoComplete="current-password"
                required
              />
            </Field>
          ) : null}
        </CardContent>
        <CardFooter>
          <SubmitButton>{t("submit")}</SubmitButton>
        </CardFooter>
      </ActionForm>
    </Card>
  );
}
