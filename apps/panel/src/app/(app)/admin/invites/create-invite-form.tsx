"use client";

import { useActionState, useEffect, useRef } from "react";
import { useTranslations } from "next-intl";
import { Field, fieldAria } from "@/components/form/field";
import { FormStatus, fieldError } from "@/components/form/form-status";
import { SubmitButton } from "@/components/form/submit-button";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { CopyField } from "@/components/ui/copy-field";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { idleState, type ActionState } from "@/lib/action-state";
import { createInviteAction, type CreatedInvite } from "./actions";
import { ActionForm } from "@/components/form/action-form";

const VALIDITY_DAYS = [1, 3, 7, 14, 30];

export function CreateInviteForm({ mailEnabled }: { mailEnabled: boolean }) {
  const t = useTranslations("admin.invites");
  const [state, action] = useActionState<ActionState<CreatedInvite>, FormData>(createInviteAction, idleState);
  const formRef = useRef<HTMLFormElement>(null);
  const emailError = fieldError(state, "email");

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
            <CardTitle>{t("createTitle")}</CardTitle>
            <CardDescription>{t("createDescription")}</CardDescription>
          </div>
        </CardHeader>
        <CardContent className="grid gap-4 sm:grid-cols-2">
          <FormStatus state={state} className="sm:col-span-2" />
          {state.status === "success" && state.data ? (
            <div className="space-y-1.5 sm:col-span-2">
              <p className="text-sm font-medium text-fg">{t("link")}</p>
              <CopyField value={state.data.url} label={t("link")} />
              <p className="text-xs text-fg-faint">{t("linkOnce")}</p>
            </div>
          ) : null}
          <Field name="email" label={t("email")} hint={t("emailHint")} error={emailError}>
            <Input {...fieldAria("email", emailError, true)} type="email" autoComplete="off" />
          </Field>
          <Field name="validDays" label={t("validity")}>
            <Select name="validDays" defaultValue="7">
              <SelectTrigger id="validDays">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {VALIDITY_DAYS.map((days) => (
                  <SelectItem key={days} value={String(days)}>
                    {t("days", { count: days })}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          {mailEnabled ? (
            <div className="flex items-center gap-2.5 sm:col-span-2">
              <Checkbox id="sendMail" name="sendMail" defaultChecked />
              <Label htmlFor="sendMail">{t("sendMail")}</Label>
            </div>
          ) : (
            <p className="text-xs text-fg-faint sm:col-span-2">{t("noMail")}</p>
          )}
        </CardContent>
        <CardFooter>
          <SubmitButton>{t("create")}</SubmitButton>
        </CardFooter>
      </ActionForm>
    </Card>
  );
}
