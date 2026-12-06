"use client";

import { useActionState, useRef } from "react";
import { useTranslations } from "next-intl";
import { ActionForm } from "@/components/form/action-form";
import { Field, fieldAria } from "@/components/form/field";
import { FormStatus, fieldError } from "@/components/form/form-status";
import { SubmitButton } from "@/components/form/submit-button";
import { Input } from "@/components/ui/input";
import { idleState, type ActionState } from "@/lib/action-state";
import { createAllocationsAction } from "../../actions";

/** Legt mehrere Ports auf einer IP an; Bereiche wie 25565-25600 und Listen mit Kommas sind erlaubt. */
export function CreateAllocationsForm({ nodeId, ips }: { nodeId: string; ips: string[] }) {
  const t = useTranslations("admin.allocations");
  const formRef = useRef<HTMLFormElement>(null);
  const [state, action] = useActionState(async (previous: ActionState, formData: FormData) => {
    const result = await createAllocationsAction(previous, formData);
    if (result.status === "success") {
      const ports = formRef.current?.elements.namedItem("ports");
      if (ports instanceof HTMLInputElement) {
        ports.value = "";
      }
    }
    return result;
  }, idleState);
  const ipError = fieldError(state, "ip");
  const portsError = fieldError(state, "ports");
  const aliasError = fieldError(state, "ipAlias");
  const notesError = fieldError(state, "notes");
  return (
    <ActionForm ref={formRef} action={action} className="grid gap-4">
      <input type="hidden" name="nodeId" value={nodeId} />
      <FormStatus state={state} />
      <div className="grid gap-4 md:grid-cols-2">
        <Field name="ip" label={t("ip")} hint={t("ipHint")} error={ipError}>
          <Input
            {...fieldAria("ip", ipError, true)}
            list="allocation-ips"
            defaultValue={ips[0] ?? "0.0.0.0"}
            className="data"
            maxLength={45}
            required
          />
        </Field>
        <datalist id="allocation-ips">
          {ips.map((ip) => (
            <option key={ip} value={ip} />
          ))}
        </datalist>
        <Field name="ports" label={t("ports")} hint={t("portsHint")} error={portsError}>
          <Input
            {...fieldAria("ports", portsError, true)}
            className="data"
            placeholder="25565-25600"
            maxLength={2000}
            required
          />
        </Field>
        <Field name="ipAlias" label={t("alias")} hint={t("aliasHint")} error={aliasError}>
          <Input {...fieldAria("ipAlias", aliasError, true)} maxLength={191} />
        </Field>
        <Field name="notes" label={t("notes")} error={notesError}>
          <Input {...fieldAria("notes", notesError)} maxLength={255} />
        </Field>
      </div>
      <div className="flex justify-end">
        <SubmitButton>{t("add")}</SubmitButton>
      </div>
    </ActionForm>
  );
}
