"use client";

import { useActionState } from "react";
import { useTranslations } from "next-intl";
import { SUPPORTED_LOCALES, type SettingsValue } from "@gsp/shared";
import { Field, fieldAria } from "@/components/form/field";
import { FormStatus, fieldError } from "@/components/form/form-status";
import { SubmitButton } from "@/components/form/submit-button";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { idleState } from "@/lib/action-state";
import { saveGeneralSettingsAction } from "./actions";
import { ActionForm } from "@/components/form/action-form";

export function GeneralSettingsForm({ defaults }: { defaults: SettingsValue<"general"> }) {
  const t = useTranslations("admin.settings.general");
  const tc = useTranslations("common");
  const [state, action] = useActionState(saveGeneralSettingsAction, idleState);
  const err = (name: string) => fieldError(state, name);
  return (
    <Card>
      <ActionForm action={action}>
        <CardHeader>
          <div className="space-y-0.5">
            <CardTitle>{t("title")}</CardTitle>
            <CardDescription>{t("description")}</CardDescription>
          </div>
        </CardHeader>
        <CardContent className="grid gap-4 sm:grid-cols-2">
          <FormStatus state={state} className="sm:col-span-2" />
          <Field name="panelName" label={t("panelName")} error={err("panelName")}>
            <Input
              {...fieldAria("panelName", err("panelName"))}
              defaultValue={defaults.panelName}
              maxLength={64}
              required
            />
          </Field>
          <Field name="defaultLocale" label={t("defaultLocale")} hint={t("defaultLocaleHint")}>
            <Select name="defaultLocale" defaultValue={defaults.defaultLocale}>
              <SelectTrigger id="defaultLocale">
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
          <Field
            name="logoUrl"
            label={t("logoUrl")}
            hint={t("logoUrlHint")}
            error={err("logoUrl")}
            className="sm:col-span-2"
          >
            <Input
              {...fieldAria("logoUrl", err("logoUrl"), true)}
              type="url"
              defaultValue={defaults.logoUrl ?? ""}
              placeholder="https://"
            />
          </Field>
        </CardContent>
        <CardFooter>
          <SubmitButton>{tc("save")}</SubmitButton>
        </CardFooter>
      </ActionForm>
    </Card>
  );
}
