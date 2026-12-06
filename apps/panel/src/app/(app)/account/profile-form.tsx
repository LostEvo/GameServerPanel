"use client";

import { useActionState } from "react";
import { useTranslations } from "next-intl";
import { SUPPORTED_LOCALES, type Locale } from "@gsp/shared";
import { Field, fieldAria } from "@/components/form/field";
import { FormStatus, fieldError } from "@/components/form/form-status";
import { SubmitButton } from "@/components/form/submit-button";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { idleState } from "@/lib/action-state";
import { updateProfileAction } from "./actions";
import { ActionForm } from "@/components/form/action-form";

export function ProfileForm({
  defaults,
}: {
  defaults: { displayName: string; username: string; locale: Locale };
}) {
  const t = useTranslations("account.profile");
  const tc = useTranslations("common");
  const [state, action] = useActionState(updateProfileAction, idleState);
  const displayNameError = fieldError(state, "displayName");
  const usernameError = fieldError(state, "username");
  return (
    <Card>
      <ActionForm action={action}>
        <CardHeader>
          <CardTitle>{t("title")}</CardTitle>
          <CardDescription>{t("description")}</CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4 sm:grid-cols-2">
          <FormStatus state={state} className="sm:col-span-2" />
          <Field
            name="displayName"
            label={t("displayName")}
            hint={t("displayNameHint")}
            error={displayNameError}
          >
            <Input
              {...fieldAria("displayName", displayNameError, true)}
              defaultValue={defaults.displayName}
              maxLength={64}
              autoComplete="nickname"
            />
          </Field>
          <Field name="username" label={t("username")} hint={t("usernameHint")} error={usernameError}>
            <Input
              {...fieldAria("username", usernameError, true)}
              defaultValue={defaults.username}
              autoComplete="username"
              required
            />
          </Field>
          <Field name="locale" label={tc("language")}>
            <Select name="locale" defaultValue={defaults.locale}>
              <SelectTrigger id="locale">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {SUPPORTED_LOCALES.map((locale) => (
                  <SelectItem key={locale} value={locale}>
                    {tc(`languages.${locale}`)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
        </CardContent>
        <CardFooter>
          <SubmitButton>{tc("save")}</SubmitButton>
        </CardFooter>
      </ActionForm>
    </Card>
  );
}
