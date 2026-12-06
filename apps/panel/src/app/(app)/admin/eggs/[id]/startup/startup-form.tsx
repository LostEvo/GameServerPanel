"use client";

import { useActionState } from "react";
import { useTranslations } from "next-intl";
import { ActionForm } from "@/components/form/action-form";
import { Field, fieldAria } from "@/components/form/field";
import { FormStatus, fieldError } from "@/components/form/form-status";
import { SubmitButton } from "@/components/form/submit-button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { idleState } from "@/lib/action-state";
import { updateEggStartupAction } from "../../actions";
import { EditorSection } from "../section";

export function EggStartupForm({
  values,
  readOnly,
}: {
  values: { id: string; startup: string; stopCommand: string; dockerImages: Record<string, string> };
  readOnly: boolean;
}) {
  const t = useTranslations("admin.eggs.form");
  const tc = useTranslations("common");
  const [state, action] = useActionState(updateEggStartupAction, idleState);
  const err = (name: string) => fieldError(state, name);
  const images = Object.entries(values.dockerImages)
    .map(([label, image]) => (label === image ? image : `${label}|${image}`))
    .join("\n");
  return (
    <ActionForm action={action}>
      <input type="hidden" name="id" value={values.id} />
      <fieldset disabled={readOnly} className="grid gap-5">
        <FormStatus state={state} />
        <EditorSection title={t("startupSection")} description={t("startupSectionDescription")}>
          <Field name="startup" label={t("startup")} hint={t("startupHint")} error={err("startup")}>
            <Textarea
              {...fieldAria("startup", err("startup"), true)}
              className="font-mono"
              defaultValue={values.startup}
              rows={3}
              spellCheck={false}
              required
            />
          </Field>
          <Field
            name="stopCommand"
            label={t("stopCommand")}
            hint={t("stopCommandHint")}
            error={err("stopCommand")}
          >
            <Input
              {...fieldAria("stopCommand", err("stopCommand"), true)}
              className="max-w-sm font-mono"
              defaultValue={values.stopCommand}
              maxLength={191}
              required
            />
          </Field>
        </EditorSection>
        <EditorSection title={t("dockerImages")} description={t("dockerImagesDescription")}>
          <Field
            name="dockerImages"
            label={t("dockerImages")}
            hint={t("dockerImagesHint")}
            error={err("dockerImages")}
          >
            <Textarea
              {...fieldAria("dockerImages", err("dockerImages"), true)}
              className="font-mono"
              defaultValue={images}
              rows={Math.min(12, Math.max(3, Object.keys(values.dockerImages).length + 1))}
              spellCheck={false}
              required
            />
          </Field>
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
