"use client";

import { useActionState } from "react";
import { useTranslations } from "next-intl";
import { ActionForm } from "@/components/form/action-form";
import { Field, fieldAria } from "@/components/form/field";
import { FormStatus, fieldError } from "@/components/form/form-status";
import { SubmitButton } from "@/components/form/submit-button";
import { VariableFields, type VariableFieldValue } from "@/components/servers/variable-fields";
import { Textarea } from "@/components/ui/textarea";
import { idleState } from "@/lib/action-state";
import { updateStartupAction } from "../../actions";
import { ImageField } from "../../image-field";
import { FormSection } from "../../server-fields";

export function StartupForm({
  id,
  startup,
  image,
  images,
  variables,
}: {
  id: string;
  startup: string;
  image: string;
  images: { label: string; image: string }[];
  variables: VariableFieldValue[];
}) {
  const t = useTranslations("admin.servers.form");
  const [state, action] = useActionState(updateStartupAction, idleState);
  const err = (name: string) => fieldError(state, name);
  return (
    <ActionForm action={action} className="grid gap-5">
      <input type="hidden" name="id" value={id} />
      <FormStatus state={state} />
      <FormSection title={t("software")} description={t("softwareDescription")}>
        <ImageField images={images} value={image} error={err("image")} />
        <Field
          name="startup"
          label={t("startup")}
          hint={t("startupHint")}
          error={err("startup")}
          className="sm:col-span-2"
        >
          <Textarea
            {...fieldAria("startup", err("startup"), true)}
            defaultValue={startup}
            maxLength={4096}
            rows={3}
            spellCheck={false}
            className="data"
            required
          />
        </Field>
      </FormSection>
      <FormSection title={t("variables")} description={t("variablesDescription")} columns={false}>
        {variables.length === 0 ? (
          <p className="text-sm text-fg-muted">{t("noVariables")}</p>
        ) : (
          <VariableFields variables={variables} errors={err} showRules />
        )}
      </FormSection>
      <div>
        <SubmitButton>{t("save")}</SubmitButton>
      </div>
    </ActionForm>
  );
}
