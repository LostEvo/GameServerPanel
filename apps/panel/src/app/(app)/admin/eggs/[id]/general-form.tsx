"use client";

import { useActionState } from "react";
import { useTranslations } from "next-intl";
import { ActionForm } from "@/components/form/action-form";
import { Field, fieldAria } from "@/components/form/field";
import { FormStatus, fieldError } from "@/components/form/form-status";
import { SubmitButton } from "@/components/form/submit-button";
import { ToggleRow } from "@/components/form/toggle-row";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { idleState } from "@/lib/action-state";
import { updateEggGeneralAction } from "../actions";
import type { NestOption } from "../create-egg-dialog";
import { EditorSection } from "./section";

export interface EggGeneralValues {
  id: string;
  nestId: string;
  name: string;
  author: string;
  description: string;
  features: string[];
  fileDenylist: string[];
  forceOutgoingIp: boolean;
  updateUrl: string;
}

export function EggGeneralForm({
  values,
  nests,
  readOnly,
}: {
  values: EggGeneralValues;
  nests: NestOption[];
  readOnly: boolean;
}) {
  const t = useTranslations("admin.eggs.form");
  const tc = useTranslations("common");
  const [state, action] = useActionState(updateEggGeneralAction, idleState);
  const err = (name: string) => fieldError(state, name);
  return (
    <ActionForm action={action}>
      <input type="hidden" name="id" value={values.id} />
      <fieldset disabled={readOnly} className="grid gap-5">
        <FormStatus state={state} />
        <EditorSection title={t("general")} description={t("generalDescription")} className="sm:grid-cols-2">
          <Field name="name" label={t("name")} error={err("name")}>
            <Input {...fieldAria("name", err("name"))} defaultValue={values.name} maxLength={64} required />
          </Field>
          <Field name="nestId" label={t("nest")} error={err("nestId")}>
            <Select name="nestId" defaultValue={values.nestId} disabled={readOnly}>
              <SelectTrigger id="nestId" aria-invalid={err("nestId") ? true : undefined}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {nests.map((nest) => (
                  <SelectItem key={nest.id} value={nest.id}>
                    {nest.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          <Field name="author" label={t("author")} hint={t("authorHint")} error={err("author")}>
            <Input
              {...fieldAria("author", err("author"), true)}
              defaultValue={values.author}
              maxLength={191}
              required
            />
          </Field>
          <Field name="updateUrl" label={t("updateUrl")} hint={t("updateUrlHint")} error={err("updateUrl")}>
            <Input
              {...fieldAria("updateUrl", err("updateUrl"), true)}
              type="url"
              defaultValue={values.updateUrl}
              maxLength={512}
              placeholder="https://"
            />
          </Field>
          <Field
            name="description"
            label={t("description")}
            error={err("description")}
            className="sm:col-span-2"
          >
            <Textarea
              {...fieldAria("description", err("description"))}
              defaultValue={values.description}
              rows={3}
            />
          </Field>
        </EditorSection>
        <EditorSection
          title={t("advanced")}
          description={t("advancedDescription")}
          className="sm:grid-cols-2"
        >
          <Field name="features" label={t("features")} hint={t("featuresHint")} error={err("features")}>
            <Textarea
              {...fieldAria("features", err("features"), true)}
              className="font-mono"
              defaultValue={values.features.join("\n")}
              rows={4}
              spellCheck={false}
            />
          </Field>
          <Field
            name="fileDenylist"
            label={t("fileDenylist")}
            hint={t("fileDenylistHint")}
            error={err("fileDenylist")}
          >
            <Textarea
              {...fieldAria("fileDenylist", err("fileDenylist"), true)}
              className="font-mono"
              defaultValue={values.fileDenylist.join("\n")}
              rows={4}
              spellCheck={false}
            />
          </Field>
          <div className="sm:col-span-2">
            <ToggleRow
              name="forceOutgoingIp"
              label={t("forceOutgoingIp")}
              description={t("forceOutgoingIpHint")}
              defaultChecked={values.forceOutgoingIp}
              disabled={readOnly}
            />
          </div>
        </EditorSection>
        {readOnly ? null : (
          <div className="flex justify-end">
            <SubmitButton>{tc("save")}</SubmitButton>
          </div>
        )}
      </fieldset>
    </ActionForm>
  );
}
