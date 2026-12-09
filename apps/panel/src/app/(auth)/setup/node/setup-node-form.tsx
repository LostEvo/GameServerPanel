"use client";

import { useActionState, useState } from "react";
import { useTranslations } from "next-intl";
import { ActionForm } from "@/components/form/action-form";
import { Field, fieldAria } from "@/components/form/field";
import { FormStatus, fieldError } from "@/components/form/form-status";
import { SubmitButton } from "@/components/form/submit-button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { idleState } from "@/lib/action-state";
import { setupNodeAction } from "../actions";

export function SetupNodeForm({ localFqdn, defaultName }: { localFqdn: string; defaultName: string }) {
  const t = useTranslations("setup.node");
  const [state, action] = useActionState(setupNodeAction, idleState);
  const [sameHost, setSameHost] = useState(localFqdn !== "");
  const err = (name: string) => fieldError(state, name);
  return (
    <ActionForm action={action} className="grid gap-4">
      <FormStatus state={state} />
      <Field name="name" label={t("name")} error={err("name")}>
        <Input {...fieldAria("name", err("name"))} defaultValue={defaultName} required maxLength={64} />
      </Field>
      <div className="flex items-start justify-between gap-4">
        <div className="space-y-0.5">
          <Label htmlFor="sameHost">{t("sameHost")}</Label>
          <p className="text-xs text-fg-faint">{sameHost ? t("sameHostOn") : t("sameHostOff")}</p>
        </div>
        <Switch id="sameHost" name="sameHost" value="on" checked={sameHost} onCheckedChange={setSameHost} />
      </div>
      <Field name="fqdn" label={t("fqdn")} hint={t("fqdnHint")} error={err("fqdn")}>
        <Input
          {...fieldAria("fqdn", err("fqdn"), true)}
          defaultValue={localFqdn}
          placeholder="node1.example.com"
          required
          maxLength={191}
        />
      </Field>
      <div className="grid grid-cols-2 gap-3">
        <Field name="memoryGib" label={t("memory")} error={err("memoryGib")}>
          <Input
            {...fieldAria("memoryGib", err("memoryGib"))}
            type="number"
            min={1}
            defaultValue={8}
            required
          />
        </Field>
        <Field name="diskGib" label={t("disk")} error={err("diskGib")}>
          <Input
            {...fieldAria("diskGib", err("diskGib"))}
            type="number"
            min={1}
            defaultValue={100}
            required
          />
        </Field>
      </div>
      <p className="text-xs text-fg-faint">{t("resourcesHint")}</p>
      <SubmitButton className="w-full">{t("submit")}</SubmitButton>
    </ActionForm>
  );
}
