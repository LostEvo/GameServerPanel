"use client";

import { useActionState, useMemo, useState } from "react";
import { useFormatter, useTranslations } from "next-intl";
import {
  SCHEDULE_PRESETS,
  SCHEDULE_TIME_ZONE,
  scheduleCronSchema,
  upcomingScheduleRuns,
  type ScheduleCron,
} from "@gsp/shared";
import { ActionForm } from "@/components/form/action-form";
import { Field, fieldAria } from "@/components/form/field";
import { FormStatus, fieldError } from "@/components/form/form-status";
import { SubmitButton } from "@/components/form/submit-button";
import { ToggleRow } from "@/components/form/toggle-row";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { idleState } from "@/lib/action-state";
import { createScheduleAction, updateScheduleAction } from "./actions";

const CRON_FIELDS = ["minute", "hour", "dayOfMonth", "month", "dayOfWeek"] as const;
const PRESETS = Object.keys(SCHEDULE_PRESETS) as (keyof typeof SCHEDULE_PRESETS)[];
const PREVIEW_COUNT = 5;
const PREVIEW_FORMAT = {
  weekday: "short",
  day: "2-digit",
  month: "2-digit",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
} as const;

export interface ScheduleFormValues {
  id: string;
  name: string;
  cron: ScheduleCron;
  enabled: boolean;
  onlyWhenOnline: boolean;
}

export function ScheduleForm({
  shortId,
  schedule,
  renderedAt,
}: {
  shortId: string;
  /** null: neuen Zeitplan anlegen */
  schedule: ScheduleFormValues | null;
  /** Zeitpunkt der Anzeige (vom Server), Ausgangspunkt der Vorschau */
  renderedAt: string;
}) {
  const t = useTranslations("servers.schedules");
  const format = useFormatter();
  const [state, action] = useActionState(schedule ? updateScheduleAction : createScheduleAction, idleState);
  const [cron, setCron] = useState<ScheduleCron>(schedule?.cron ?? SCHEDULE_PRESETS.daily);
  const err = (name: string) => fieldError(state, name);

  const preview = useMemo(() => {
    const parsed = scheduleCronSchema.safeParse(cron);
    return parsed.success ? upcomingScheduleRuns(parsed.data, new Date(renderedAt), PREVIEW_COUNT) : null;
  }, [cron, renderedAt]);

  return (
    <ActionForm action={action}>
      <Card>
        <CardHeader>
          <div className="space-y-0.5">
            <CardTitle>{schedule ? t("settings") : t("new")}</CardTitle>
            <CardDescription>{t("formDescription", { timeZone: SCHEDULE_TIME_ZONE })}</CardDescription>
          </div>
        </CardHeader>
        <CardContent className="grid gap-5">
          <input type="hidden" name="shortId" value={shortId} />
          {schedule ? <input type="hidden" name="id" value={schedule.id} /> : null}
          <FormStatus state={state} />
          <Field name="name" label={t("name")} error={err("name")}>
            <Input
              {...fieldAria("name", err("name"))}
              defaultValue={schedule?.name ?? ""}
              maxLength={191}
              required
              autoFocus={!schedule}
            />
          </Field>

          <div className="grid gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-xs text-fg-faint">{t("presets.label")}</span>
              {PRESETS.map((preset) => (
                <Button
                  key={preset}
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={() => {
                    setCron(SCHEDULE_PRESETS[preset]);
                  }}
                >
                  {t(`presets.${preset}`)}
                </Button>
              ))}
            </div>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
              {CRON_FIELDS.map((field) => (
                <Field key={field} name={field} label={t(`cron.${field}`)} error={err(field)}>
                  <Input
                    {...fieldAria(field, err(field))}
                    className="font-mono"
                    value={cron[field]}
                    maxLength={64}
                    spellCheck={false}
                    autoComplete="off"
                    onChange={(event) => {
                      const value = event.target.value;
                      setCron((previous) => ({ ...previous, [field]: value }));
                    }}
                  />
                </Field>
              ))}
            </div>
            <p className="text-xs text-fg-faint">{t("cronHint")}</p>
          </div>

          <div className="rounded-md border border-line bg-sunken px-3 py-2.5">
            <p className="text-xs font-medium text-fg-muted">{t("preview")}</p>
            {preview === null ? (
              <p className="pt-1 text-xs text-negative">{t("previewInvalid")}</p>
            ) : (
              <ul className="data grid gap-0.5 pt-1 text-xs text-fg-muted" aria-label={t("preview")}>
                {preview.map((run) => (
                  <li key={run.toISOString()}>{format.dateTime(run, PREVIEW_FORMAT)}</li>
                ))}
              </ul>
            )}
          </div>

          <div className="divide-y divide-line">
            <ToggleRow
              name="enabled"
              label={t("enabled")}
              description={t("enabledHint")}
              defaultChecked={schedule?.enabled ?? true}
            />
            <ToggleRow
              name="onlyWhenOnline"
              label={t("onlyWhenOnline")}
              description={t("onlyWhenOnlineHint")}
              defaultChecked={schedule?.onlyWhenOnline ?? false}
            />
          </div>
        </CardContent>
        <CardFooter>
          <SubmitButton>{schedule ? t("save") : t("create")}</SubmitButton>
        </CardFooter>
      </Card>
    </ActionForm>
  );
}
