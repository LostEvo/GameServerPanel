"use client";

import { useActionState } from "react";
import { useTranslations } from "next-intl";
import { ActionForm } from "@/components/form/action-form";
import { FormStatus, fieldError } from "@/components/form/form-status";
import { SubmitButton } from "@/components/form/submit-button";
import { VariableFields, type VariableFieldValue } from "@/components/servers/variable-fields";
import { idleState } from "@/lib/action-state";
import { updateVariablesAction } from "../../actions";

export function VariablesForm({
  shortId,
  variables,
  canEdit,
}: {
  shortId: string;
  variables: VariableFieldValue[];
  canEdit: boolean;
}) {
  const tc = useTranslations("common");
  const [state, action] = useActionState(updateVariablesAction, idleState);
  return (
    <ActionForm action={action} className="grid gap-4">
      <input type="hidden" name="shortId" value={shortId} />
      <FormStatus state={state} />
      <VariableFields variables={variables} errors={(name) => fieldError(state, name)} showRules={false} />
      {canEdit && variables.some((variable) => variable.editable) ? (
        <div>
          <SubmitButton>{tc("save")}</SubmitButton>
        </div>
      ) : null}
    </ActionForm>
  );
}
