"use client";

import { useActionState, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { useTranslations } from "next-intl";
import { ActionForm } from "@/components/form/action-form";
import { Field, fieldAria } from "@/components/form/field";
import { FormStatus, fieldError } from "@/components/form/form-status";
import { SubmitButton } from "@/components/form/submit-button";
import { ToggleRow } from "@/components/form/toggle-row";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { idleState, type ActionState } from "@/lib/action-state";
import { saveEggVariableAction } from "../../actions";

export interface VariableValues {
  id: string;
  name: string;
  description: string;
  envName: string;
  defaultValue: string;
  userViewable: boolean;
  userEditable: boolean;
  rules: string;
  sort: number;
}

function VariableForm({
  eggId,
  variable,
  onSaved,
}: {
  eggId: string;
  variable: VariableValues | null;
  onSaved: () => void;
}) {
  const t = useTranslations("admin.eggs.variables");
  const tc = useTranslations("common");
  const [state, action] = useActionState(async (previous: ActionState, formData: FormData) => {
    const result = await saveEggVariableAction(previous, formData);
    if (result.status === "success") {
      toast.success(result.message);
      onSaved();
    }
    return result;
  }, idleState);
  const err = (name: string) => fieldError(state, name);
  return (
    <ActionForm action={action} className="grid gap-4 sm:grid-cols-2">
      <input type="hidden" name="eggId" value={eggId} />
      {variable ? <input type="hidden" name="variableId" value={variable.id} /> : null}
      <FormStatus state={state} className="sm:col-span-2" />
      <Field name="name" label={t("name")} error={err("name")}>
        <Input
          {...fieldAria("name", err("name"))}
          defaultValue={variable?.name}
          maxLength={191}
          required
          autoFocus
        />
      </Field>
      <Field name="envName" label={t("envName")} hint={t("envNameHint")} error={err("envName")}>
        <Input
          {...fieldAria("envName", err("envName"), true)}
          className="font-mono"
          defaultValue={variable?.envName}
          maxLength={191}
          spellCheck={false}
          autoCapitalize="characters"
          required
        />
      </Field>
      <Field name="description" label={t("description")} error={err("description")} className="sm:col-span-2">
        <Textarea
          {...fieldAria("description", err("description"))}
          defaultValue={variable?.description}
          rows={2}
        />
      </Field>
      <Field name="defaultValue" label={t("defaultValue")} error={err("defaultValue")}>
        <Input
          {...fieldAria("defaultValue", err("defaultValue"))}
          className="font-mono"
          defaultValue={variable?.defaultValue}
          spellCheck={false}
        />
      </Field>
      <Field name="sort" label={t("sort")} hint={t("sortHint")} error={err("sort")}>
        <Input
          {...fieldAria("sort", err("sort"), true)}
          type="number"
          inputMode="numeric"
          min={0}
          max={10000}
          defaultValue={variable ? String(variable.sort) : ""}
        />
      </Field>
      <Field
        name="rules"
        label={t("rules")}
        hint={t("rulesHint")}
        error={err("rules")}
        className="sm:col-span-2"
      >
        <Input
          {...fieldAria("rules", err("rules"), true)}
          className="font-mono"
          defaultValue={variable?.rules ?? "required|string|max:64"}
          maxLength={2000}
          spellCheck={false}
        />
      </Field>
      <div className="divide-y divide-line sm:col-span-2">
        <ToggleRow
          name="userViewable"
          label={t("userViewable")}
          description={t("userViewableHint")}
          defaultChecked={variable?.userViewable ?? true}
        />
        <ToggleRow
          name="userEditable"
          label={t("userEditable")}
          description={t("userEditableHint")}
          defaultChecked={variable?.userEditable ?? true}
        />
      </div>
      <DialogFooter className="sm:col-span-2">
        <SubmitButton>{variable ? tc("save") : t("create")}</SubmitButton>
      </DialogFooter>
    </ActionForm>
  );
}

export function VariableDialog({
  eggId,
  variable,
  trigger,
}: {
  eggId: string;
  variable: VariableValues | null;
  trigger: ReactNode;
}) {
  const t = useTranslations("admin.eggs.variables");
  const tc = useTranslations("common");
  const [open, setOpen] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>{trigger}</DialogTrigger>
      <DialogContent closeLabel={tc("close")} className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{variable ? t("editNamed", { name: variable.name }) : t("new")}</DialogTitle>
          <DialogDescription>{t("dialogDescription")}</DialogDescription>
        </DialogHeader>
        {open ? (
          <VariableForm
            eggId={eggId}
            variable={variable}
            onSaved={() => {
              setOpen(false);
            }}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
