"use client";

import { useActionState } from "react";
import { SendIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { SMTP_SECURITY, type SettingsValue } from "@gsp/shared";
import { Field, fieldAria } from "@/components/form/field";
import { FormStatus, fieldError } from "@/components/form/form-status";
import { SubmitButton } from "@/components/form/submit-button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { idleState } from "@/lib/action-state";
import { saveMailSettingsAction, sendTestMailAction } from "./actions";
import { ToggleRow } from "@/components/form/toggle-row";
import { ActionForm } from "@/components/form/action-form";

type MailDefaults = Omit<SettingsValue<"mail">, "password"> & { hasPassword: boolean };

function TestMailButton({ adminEmail }: { adminEmail: string }) {
  const t = useTranslations("admin.settings.mail");
  const [state, action] = useActionState(sendTestMailAction, idleState);
  return (
    <ActionForm action={action} className="grid gap-3">
      <FormStatus state={state} />
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-xs text-fg-faint">{t("testHint", { email: adminEmail })}</p>
        <SubmitButton variant="secondary" size="sm">
          <SendIcon />
          {t("test")}
        </SubmitButton>
      </div>
    </ActionForm>
  );
}

export function MailSettingsForm({
  defaults,
  active,
  adminEmail,
}: {
  defaults: MailDefaults;
  active: boolean;
  adminEmail: string;
}) {
  const t = useTranslations("admin.settings.mail");
  const tc = useTranslations("common");
  const [state, action] = useActionState(saveMailSettingsAction, idleState);
  const err = (name: string) => fieldError(state, name);
  return (
    <Card>
      <ActionForm action={action}>
        <CardHeader>
          <div className="space-y-0.5">
            <CardTitle className="flex items-center gap-2">
              {t("title")}
              <Badge tone={active ? "positive" : "neutral"}>{active ? t("active") : t("inactive")}</Badge>
            </CardTitle>
            <CardDescription>{t("description")}</CardDescription>
          </div>
        </CardHeader>
        <CardContent className="grid gap-4 sm:grid-cols-2">
          <FormStatus state={state} className="sm:col-span-2" />
          <div className="sm:col-span-2">
            <ToggleRow
              name="enabled"
              label={t("enabled")}
              description={t("enabledHint")}
              defaultChecked={defaults.enabled}
            />
          </div>
          <Field name="host" label={t("host")} error={err("host")}>
            <Input
              {...fieldAria("host", err("host"))}
              defaultValue={defaults.host}
              placeholder="smtp.example.com"
              autoComplete="off"
            />
          </Field>
          <div className="grid grid-cols-[minmax(0,7rem)_1fr] gap-4">
            <Field name="port" label={t("port")} error={err("port")}>
              <Input
                {...fieldAria("port", err("port"))}
                type="number"
                min={1}
                max={65535}
                defaultValue={defaults.port}
                required
              />
            </Field>
            <Field name="security" label={t("security")}>
              <Select name="security" defaultValue={defaults.security}>
                <SelectTrigger id="security">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {SMTP_SECURITY.map((mode) => (
                    <SelectItem key={mode} value={mode}>
                      {t(`securityModes.${mode}`)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
          </div>
          <Field name="username" label={t("username")} error={err("username")}>
            <Input
              {...fieldAria("username", err("username"))}
              defaultValue={defaults.username}
              autoComplete="off"
            />
          </Field>
          <Field
            name="password"
            label={t("password")}
            hint={defaults.hasPassword ? t("passwordKeep") : t("passwordHint")}
            error={err("password")}
          >
            <Input
              {...fieldAria("password", err("password"), true)}
              type="password"
              autoComplete="new-password"
              placeholder={defaults.hasPassword ? "••••••••" : undefined}
            />
          </Field>
          {defaults.hasPassword ? (
            <div className="flex items-center gap-2.5 sm:col-span-2">
              <Checkbox id="clearPassword" name="clearPassword" />
              <Label htmlFor="clearPassword">{t("clearPassword")}</Label>
            </div>
          ) : null}
          <Field name="fromAddress" label={t("fromAddress")} error={err("fromAddress")}>
            <Input
              {...fieldAria("fromAddress", err("fromAddress"))}
              type="email"
              defaultValue={defaults.fromAddress}
              placeholder="panel@example.com"
            />
          </Field>
          <Field name="fromName" label={t("fromName")} error={err("fromName")}>
            <Input
              {...fieldAria("fromName", err("fromName"))}
              defaultValue={defaults.fromName}
              maxLength={64}
            />
          </Field>
        </CardContent>
        <CardFooter>
          <SubmitButton>{tc("save")}</SubmitButton>
        </CardFooter>
      </ActionForm>
      {active ? (
        <div className="border-t border-line px-4.5 py-3.5">
          <TestMailButton adminEmail={adminEmail} />
        </div>
      ) : null}
    </Card>
  );
}
