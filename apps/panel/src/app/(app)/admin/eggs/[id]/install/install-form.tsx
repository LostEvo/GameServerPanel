"use client";

import { useActionState } from "react";
import { useTranslations } from "next-intl";
import { ActionForm } from "@/components/form/action-form";
import { Field, fieldAria } from "@/components/form/field";
import { FormStatus, fieldError } from "@/components/form/form-status";
import { SubmitButton } from "@/components/form/submit-button";
import { CodeEditor } from "@/components/ui/code-editor";
import { Input } from "@/components/ui/input";
import { idleState } from "@/lib/action-state";
import { updateEggInstallAction } from "../../actions";
import { EditorSection } from "../section";

export function EggInstallForm({
  values,
  readOnly,
}: {
  values: { id: string; installContainer: string; installEntrypoint: string; installScript: string };
  readOnly: boolean;
}) {
  const t = useTranslations("admin.eggs.form");
  const tc = useTranslations("common");
  const [state, action] = useActionState(updateEggInstallAction, idleState);
  const err = (name: string) => fieldError(state, name);
  return (
    <ActionForm action={action}>
      <input type="hidden" name="id" value={values.id} />
      <fieldset disabled={readOnly} className="grid gap-5">
        <FormStatus state={state} />
        <EditorSection
          title={t("installSection")}
          description={t("installSectionDescription")}
          className="sm:grid-cols-2"
        >
          <Field
            name="installContainer"
            label={t("installContainer")}
            hint={t("installContainerHint")}
            error={err("installContainer")}
          >
            <Input
              {...fieldAria("installContainer", err("installContainer"), true)}
              className="font-mono"
              defaultValue={values.installContainer}
              maxLength={191}
              spellCheck={false}
              required
            />
          </Field>
          <Field
            name="installEntrypoint"
            label={t("installEntrypoint")}
            hint={t("installEntrypointHint")}
            error={err("installEntrypoint")}
          >
            <Input
              {...fieldAria("installEntrypoint", err("installEntrypoint"), true)}
              className="font-mono"
              defaultValue={values.installEntrypoint}
              maxLength={64}
              required
            />
          </Field>
          <Field
            name="installScript"
            label={t("installScript")}
            hint={t("installScriptHint")}
            error={err("installScript")}
            className="sm:col-span-2"
          >
            <CodeEditor
              name="installScript"
              language="shell"
              label={t("installScript")}
              defaultValue={values.installScript}
              invalid={Boolean(err("installScript"))}
              describedBy={err("installScript") ? "installScript-error" : "installScript-hint"}
              minHeight={320}
              readOnly={readOnly}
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
