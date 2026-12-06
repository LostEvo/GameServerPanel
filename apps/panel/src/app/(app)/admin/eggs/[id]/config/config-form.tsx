"use client";

import { useActionState } from "react";
import { useTranslations } from "next-intl";
import { ActionForm } from "@/components/form/action-form";
import { Field } from "@/components/form/field";
import { FormStatus, fieldError } from "@/components/form/form-status";
import { SubmitButton } from "@/components/form/submit-button";
import { CodeEditor } from "@/components/ui/code-editor";
import { idleState } from "@/lib/action-state";
import { updateEggConfigAction } from "../../actions";
import { EditorSection } from "../section";

const FIELDS = ["configFiles", "startupDetection", "configLogs"] as const;

export function EggConfigForm({
  values,
  readOnly,
}: {
  values: { id: string } & Record<(typeof FIELDS)[number], string>;
  readOnly: boolean;
}) {
  const t = useTranslations("admin.eggs.form");
  const tc = useTranslations("common");
  const [state, action] = useActionState(updateEggConfigAction, idleState);
  return (
    <ActionForm action={action}>
      <input type="hidden" name="id" value={values.id} />
      <fieldset disabled={readOnly} className="grid gap-5">
        <FormStatus state={state} />
        <EditorSection title={t("configSection")} description={t("configSectionDescription")}>
          {FIELDS.map((field) => {
            const error = fieldError(state, field);
            return (
              <Field key={field} name={field} label={t(field)} hint={t(`${field}Hint`)} error={error}>
                <CodeEditor
                  name={field}
                  language="json"
                  label={t(field)}
                  defaultValue={values[field]}
                  invalid={Boolean(error)}
                  describedBy={error ? `${field}-error` : `${field}-hint`}
                  minHeight={field === "configLogs" ? 80 : 140}
                  readOnly={readOnly}
                />
              </Field>
            );
          })}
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
