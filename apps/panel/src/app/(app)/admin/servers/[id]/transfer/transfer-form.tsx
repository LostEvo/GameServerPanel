"use client";

import { useActionState, useState } from "react";
import { useTranslations } from "next-intl";
import { ActionForm } from "@/components/form/action-form";
import { Field } from "@/components/form/field";
import { FormStatus, fieldError } from "@/components/form/form-status";
import { SubmitButton } from "@/components/form/submit-button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { idleState } from "@/lib/action-state";
import { startTransferAction } from "../../actions";
import { AllocationFields, FormSection, type AllocationOption } from "../../server-fields";

export interface TransferNodeOption {
  id: string;
  name: string;
  location: string;
  maintenance: boolean;
  allocations: AllocationOption[];
}

export function TransferForm({ id, nodes }: { id: string; nodes: TransferNodeOption[] }) {
  const t = useTranslations("admin.servers.transfer");
  const tf = useTranslations("admin.servers.form");
  const [state, action] = useActionState(startTransferAction, idleState);
  const err = (name: string) => fieldError(state, name);
  const [nodeId, setNodeId] = useState(nodes.find((node) => !node.maintenance)?.id ?? nodes[0]?.id ?? "");
  const node = nodes.find((entry) => entry.id === nodeId);
  return (
    <ActionForm action={action} className="grid gap-5">
      <input type="hidden" name="id" value={id} />
      <FormStatus state={state} />
      <FormSection title={t("formTitle")} description={t("formDescription")}>
        <Field name="nodeId" label={t("targetNode")} error={err("nodeId")} className="sm:col-span-2">
          <Select name="nodeId" value={nodeId} onValueChange={setNodeId} required>
            <SelectTrigger id="nodeId" aria-invalid={err("nodeId") ? true : undefined}>
              <SelectValue placeholder={tf("chooseNode")} />
            </SelectTrigger>
            <SelectContent>
              {nodes.map((entry) => (
                <SelectItem key={entry.id} value={entry.id}>
                  {entry.maintenance ? tf("nodeMaintenance", { name: entry.name }) : entry.name}
                  <span className="text-fg-faint"> · {entry.location}</span>
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
        <AllocationFields
          key={nodeId}
          allocations={node?.allocations ?? []}
          primaryId={node?.allocations[0]?.id ?? ""}
          additionalIds={[]}
          errors={err}
        />
      </FormSection>
      <div>
        <SubmitButton disabled={!node || node.allocations.length === 0}>{t("start")}</SubmitButton>
      </div>
    </ActionForm>
  );
}
