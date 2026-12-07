"use client";

import { useActionState, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { useTranslations } from "next-intl";
import { ActionForm } from "@/components/form/action-form";
import { Field, fieldAria } from "@/components/form/field";
import { FormStatus, fieldError } from "@/components/form/form-status";
import { SubmitButton } from "@/components/form/submit-button";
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
import { saveNestAction } from "./actions";

export interface NestValues {
  id: string;
  name: string;
  author: string;
  description: string;
}

function NestForm({
  nest,
  defaultAuthor,
  onSaved,
}: {
  nest: NestValues | null;
  defaultAuthor: string;
  onSaved: () => void;
}) {
  const t = useTranslations("admin.nests");
  const tc = useTranslations("common");
  const [state, action] = useActionState(async (previous: ActionState, formData: FormData) => {
    const result = await saveNestAction(previous, formData);
    if (result.status === "success") {
      toast.success(result.message);
      onSaved();
    }
    return result;
  }, idleState);
  const err = (name: string) => fieldError(state, name);
  return (
    <ActionForm action={action} className="grid gap-4">
      {nest ? <input type="hidden" name="id" value={nest.id} /> : null}
      <FormStatus state={state} />
      <Field name="name" label={t("name")} hint={t("nameHint")} error={err("name")}>
        <Input
          {...fieldAria("name", err("name"), true)}
          defaultValue={nest?.name}
          maxLength={64}
          required
          autoFocus
        />
      </Field>
      <Field name="author" label={t("author")} hint={t("authorHint")} error={err("author")}>
        <Input
          {...fieldAria("author", err("author"), true)}
          defaultValue={nest?.author ?? defaultAuthor}
          maxLength={191}
          required
        />
      </Field>
      <Field name="description" label={t("descriptionLabel")} error={err("description")}>
        <Textarea
          {...fieldAria("description", err("description"))}
          defaultValue={nest?.description}
          maxLength={2000}
          rows={3}
        />
      </Field>
      <DialogFooter>
        <SubmitButton>{nest ? tc("save") : t("create")}</SubmitButton>
      </DialogFooter>
    </ActionForm>
  );
}

/** Dialog zum Anlegen bzw. Bearbeiten eines Nests. */
export function NestDialog({
  nest,
  defaultAuthor,
  trigger,
}: {
  nest: NestValues | null;
  defaultAuthor: string;
  trigger: ReactNode;
}) {
  const t = useTranslations("admin.nests");
  const tc = useTranslations("common");
  const [open, setOpen] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>{trigger}</DialogTrigger>
      <DialogContent closeLabel={tc("close")}>
        <DialogHeader>
          <DialogTitle>{nest ? t("edit") : t("new")}</DialogTitle>
          <DialogDescription>{t("dialogDescription")}</DialogDescription>
        </DialogHeader>
        {open ? (
          <NestForm
            nest={nest}
            defaultAuthor={defaultAuthor}
            onSaved={() => {
              setOpen(false);
            }}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
