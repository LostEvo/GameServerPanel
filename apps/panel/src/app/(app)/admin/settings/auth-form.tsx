"use client";

import { useActionState } from "react";
import { useTranslations } from "next-intl";
import { REGISTRATION_MODES, type SettingsValue } from "@gsp/shared";
import { Field } from "@/components/form/field";
import { FormStatus, fieldError } from "@/components/form/form-status";
import { SubmitButton } from "@/components/form/submit-button";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { CopyField } from "@/components/ui/copy-field";
import { Notice } from "@/components/ui/notice";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { idleState } from "@/lib/action-state";
import { saveAuthSettingsAction } from "./actions";
import { ToggleRow } from "@/components/form/toggle-row";
import { ActionForm } from "@/components/form/action-form";

export function AuthSettingsForm({
  defaults,
  discordConfigured,
  discordCallbackUrl,
  mailEnabled,
  ownTwoFactor,
}: {
  defaults: SettingsValue<"auth">;
  discordConfigured: boolean;
  discordCallbackUrl: string;
  mailEnabled: boolean;
  ownTwoFactor: boolean;
}) {
  const t = useTranslations("admin.settings.auth");
  const tc = useTranslations("common");
  const [state, action] = useActionState(saveAuthSettingsAction, idleState);
  return (
    <Card>
      <ActionForm action={action}>
        <CardHeader>
          <div className="space-y-0.5">
            <CardTitle>{t("title")}</CardTitle>
            <CardDescription>{t("description")}</CardDescription>
          </div>
        </CardHeader>
        <CardContent className="grid gap-5">
          <FormStatus state={state} />
          <Field
            name="registrationMode"
            label={t("registrationMode")}
            hint={t("registrationModeHint")}
            className="sm:max-w-sm"
          >
            <Select name="registrationMode" defaultValue={defaults.registrationMode}>
              <SelectTrigger id="registrationMode">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {REGISTRATION_MODES.map((mode) => (
                  <SelectItem key={mode} value={mode}>
                    {t(`modes.${mode}`)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          <div className="divide-y divide-line">
            <ToggleRow
              name="requireEmailVerification"
              label={t("requireEmailVerification")}
              description={
                mailEnabled ? t("requireEmailVerificationHint") : t("requireEmailVerificationNoMail")
              }
              defaultChecked={defaults.requireEmailVerification}
            />
            <ToggleRow
              name="enforceAdminTwoFactor"
              label={t("enforceAdminTwoFactor")}
              description={ownTwoFactor ? t("enforceAdminTwoFactorHint") : t("enforceAdminTwoFactorOwn")}
              defaultChecked={defaults.enforceAdminTwoFactor}
              error={fieldError(state, "enforceAdminTwoFactor")}
            />
            <ToggleRow
              name="discordLoginEnabled"
              label={t("discordLoginEnabled")}
              description={discordConfigured ? t("discordConfigured") : t("discordNotConfigured")}
              defaultChecked={defaults.discordLoginEnabled}
            />
          </div>
          {discordConfigured ? null : (
            <Notice tone="info" title={t("discordSetupTitle")}>
              <p className="mb-2">{t("discordSetupBody")}</p>
              <CopyField value={discordCallbackUrl} label={t("discordCallback")} />
            </Notice>
          )}
        </CardContent>
        <CardFooter>
          <SubmitButton>{tc("save")}</SubmitButton>
        </CardFooter>
      </ActionForm>
    </Card>
  );
}
