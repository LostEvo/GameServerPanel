"use client";

import { useActionState } from "react";
import { useTranslations } from "next-intl";
import {
  NODE_NOTIFICATION_EVENTS,
  NOTIFICATION_NAME_MAX,
  SERVER_NOTIFICATION_EVENTS,
  SUPPORTED_LOCALES,
  type NotificationEvent,
} from "@gsp/shared";
import { ActionForm } from "@/components/form/action-form";
import { Field, fieldAria } from "@/components/form/field";
import { FormStatus, fieldError } from "@/components/form/form-status";
import { SubmitButton } from "@/components/form/submit-button";
import { ToggleRow } from "@/components/form/toggle-row";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { idleState, type ActionState } from "@/lib/action-state";
import { notificationEventKey } from "@/lib/notifications";

export interface NotificationTargetFormValues {
  id: string | null;
  name: string;
  /** Maskierte Adresse eines bestehenden Ziels */
  webhook: string | null;
  events: readonly NotificationEvent[];
  locale: "de" | "en";
  enabled: boolean;
}

const GROUPS = {
  server: ["server.crashed", "server.install_failed"],
  backups: ["backup.completed", "backup.failed", "backup.restore_failed"],
  transfers: ["transfer.completed", "transfer.failed"],
  nodes: NODE_NOTIFICATION_EVENTS,
} as const satisfies Record<string, readonly NotificationEvent[]>;

/** Formular für ein Discord-Ziel; global (mit Node-Ereignissen) oder für einen Server. */
export function NotificationTargetForm({
  action,
  scope,
  values,
  hidden,
}: {
  action: (state: ActionState, formData: FormData) => Promise<ActionState>;
  scope: "global" | "server";
  values: NotificationTargetFormValues;
  hidden?: Record<string, string>;
}) {
  const t = useTranslations("notifications");
  const [state, formAction] = useActionState(action, idleState);
  const err = (name: string) => fieldError(state, name);
  const groups = (Object.keys(GROUPS) as (keyof typeof GROUPS)[]).filter(
    (group) => scope === "global" || group !== "nodes",
  );
  const allowed: readonly NotificationEvent[] =
    scope === "global"
      ? [...SERVER_NOTIFICATION_EVENTS, ...NODE_NOTIFICATION_EVENTS]
      : SERVER_NOTIFICATION_EVENTS;
  return (
    <ActionForm action={formAction} className="grid gap-5">
      {values.id ? <input type="hidden" name="id" value={values.id} /> : null}
      {Object.entries(hidden ?? {}).map(([name, value]) => (
        <input key={name} type="hidden" name={name} value={value} />
      ))}
      <Card>
        <CardHeader>
          <div className="space-y-0.5">
            <CardTitle>{t("webhookTitle")}</CardTitle>
            <CardDescription>{t("webhookDescription")}</CardDescription>
          </div>
        </CardHeader>
        <CardContent className="grid gap-4">
          <FormStatus state={state} />
          <Field name="name" label={t("name")} hint={t("nameHint")} error={err("name")}>
            <Input
              {...fieldAria("name", err("name"), true)}
              defaultValue={values.name}
              maxLength={NOTIFICATION_NAME_MAX}
              required
            />
          </Field>
          <Field
            name="webhookUrl"
            label={t("webhookUrl")}
            hint={values.webhook ? t("webhookKeep", { webhook: values.webhook }) : t("webhookHint")}
            error={err("webhookUrl")}
          >
            <Input
              {...fieldAria("webhookUrl", err("webhookUrl"), true)}
              type="url"
              inputMode="url"
              placeholder="https://discord.com/api/webhooks/…"
              autoComplete="off"
              spellCheck={false}
              maxLength={300}
              required={!values.id}
            />
          </Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field name="locale" label={t("locale")} hint={t("localeHint")} error={err("locale")}>
              <Select name="locale" defaultValue={values.locale}>
                <SelectTrigger id="locale">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {SUPPORTED_LOCALES.map((locale) => (
                    <SelectItem key={locale} value={locale}>
                      {t(`locales.${locale}`)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
          </div>
          <ToggleRow
            name="enabled"
            label={t("enabled")}
            description={t("enabledDescription")}
            defaultChecked={values.enabled}
          />
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <div className="space-y-0.5">
            <CardTitle>{t("eventsTitle")}</CardTitle>
            <CardDescription>
              {scope === "global" ? t("eventsDescriptionGlobal") : t("eventsDescriptionServer")}
            </CardDescription>
          </div>
        </CardHeader>
        <CardContent className="grid gap-5 sm:grid-cols-2">
          {err("events") ? (
            <p id="events-error" className="text-xs text-negative sm:col-span-2">
              {err("events")}
            </p>
          ) : null}
          {groups.map((group) => (
            <fieldset key={group} className="space-y-2.5">
              <legend className="mb-2 text-xs font-medium tracking-wide text-fg-faint uppercase">
                {t(`groups.${group}`)}
              </legend>
              {GROUPS[group]
                .filter((event) => allowed.includes(event))
                .map((event) => {
                  const id = `event-${notificationEventKey(event)}`;
                  return (
                    <div key={event} className="flex items-start gap-2.5">
                      <Checkbox
                        id={id}
                        name="events"
                        value={event}
                        defaultChecked={values.events.includes(event)}
                        className="mt-0.5"
                        aria-describedby={`${id}-hint`}
                      />
                      <div className="space-y-0.5">
                        <Label htmlFor={id} className="text-sm font-normal text-fg">
                          {t(`events.${notificationEventKey(event)}.label`)}
                        </Label>
                        <p id={`${id}-hint`} className="text-xs text-fg-faint">
                          {t(`events.${notificationEventKey(event)}.description`)}
                        </p>
                      </div>
                    </div>
                  );
                })}
            </fieldset>
          ))}
        </CardContent>
        <CardFooter>
          <SubmitButton>{values.id ? t("save") : t("create")}</SubmitButton>
        </CardFooter>
      </Card>
    </ActionForm>
  );
}
