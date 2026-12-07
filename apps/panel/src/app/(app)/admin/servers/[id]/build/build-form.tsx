"use client";

import { useActionState } from "react";
import { useTranslations } from "next-intl";
import { ActionForm } from "@/components/form/action-form";
import { FormStatus, fieldError } from "@/components/form/form-status";
import { SubmitButton } from "@/components/form/submit-button";
import { idleState } from "@/lib/action-state";
import { updateBuildAction } from "../../actions";
import {
  AllocationFields,
  FormSection,
  LimitFields,
  type AllocationOption,
  type LimitValues,
} from "../../server-fields";

export function BuildForm({
  id,
  limits,
  allocations,
  primaryId,
  assignedIds,
}: {
  id: string;
  limits: LimitValues;
  allocations: AllocationOption[];
  primaryId: string;
  assignedIds: string[];
}) {
  const t = useTranslations("admin.servers.form");
  const [state, action] = useActionState(updateBuildAction, idleState);
  const err = (name: string) => fieldError(state, name);
  return (
    <ActionForm action={action} className="grid gap-5">
      <input type="hidden" name="id" value={id} />
      <FormStatus state={state} />
      <FormSection title={t("placement")} description={t("placementDescription")}>
        <AllocationFields
          allocations={allocations}
          primaryId={primaryId}
          additionalIds={assignedIds}
          errors={err}
        />
      </FormSection>
      <LimitFields values={limits} errors={err} />
      <div>
        <SubmitButton>{t("save")}</SubmitButton>
      </div>
    </ActionForm>
  );
}
