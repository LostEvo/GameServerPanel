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
import { updateDetailsAction } from "../../actions";
import { FormSection } from "../../server-fields";

export function DetailsForm({
  values,
}: {
  values: { id: string; name: string; description: string; externalId: string; owner: string };
}) {
  const t = useTranslations("admin.servers.form");
  const [state, action] = useActionState(updateDetailsAction, idleState);
  const err = (name: string) => fieldError(state, name);
  return (
    <ActionForm action={action} className="grid gap-5">
      <input type="hidden" name="id" value={values.id} />
      <FormStatus state={state} />
      <FormSection title={t("general")} description={t("generalDescription")}>
        <Field name="name" label={t("name")} error={err("name")}>
          <Input {...fieldAria("name", err("name"))} defaultValue={values.name} maxLength={191} required />
        </Field>
        <Field name="owner" label={t("owner")} hint={t("ownerHint")} error={err("owner")}>
          <Input
            {...fieldAria("owner", err("owner"), true)}
            defaultValue={values.owner}
            maxLength={191}
            autoComplete="off"
            required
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
            maxLength={2000}
            rows={3}
          />
        </Field>
        <Field name="externalId" label={t("externalId")} hint={t("externalIdHint")} error={err("externalId")}>
          <Input
            {...fieldAria("externalId", err("externalId"), true)}
            defaultValue={values.externalId}
            maxLength={191}
            autoComplete="off"
          />
        </Field>
      </FormSection>
      <div>
        <SubmitButton>{t("save")}</SubmitButton>
      </div>
    </ActionForm>
  );
}
