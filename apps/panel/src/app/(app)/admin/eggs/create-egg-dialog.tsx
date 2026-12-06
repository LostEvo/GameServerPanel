"use client";

import { useActionState, useState, type ReactNode } from "react";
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
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { idleState } from "@/lib/action-state";
import { createEggAction } from "./actions";

export interface NestOption {
  id: string;
  name: string;
}

function CreateEggForm({ nests, defaultAuthor }: { nests: NestOption[]; defaultAuthor: string }) {
  const t = useTranslations("admin.eggs.form");
  const tn = useTranslations("admin.eggs");
  const [state, action] = useActionState(createEggAction, idleState);
  const err = (name: string) => fieldError(state, name);
  return (
    <ActionForm action={action} className="grid gap-4 sm:grid-cols-2">
      <FormStatus state={state} className="sm:col-span-2" />
      <Field name="name" label={t("name")} error={err("name")}>
        <Input {...fieldAria("name", err("name"))} maxLength={64} required autoFocus />
      </Field>
      <Field name="nestId" label={t("nest")} error={err("nestId")}>
        <Select name="nestId" defaultValue={nests[0]?.id}>
          <SelectTrigger id="nestId" aria-invalid={err("nestId") ? true : undefined}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {nests.map((nest) => (
              <SelectItem key={nest.id} value={nest.id}>
                {nest.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </Field>
      <Field
        name="author"
        label={t("author")}
        hint={t("authorHint")}
        error={err("author")}
        className="sm:col-span-2"
      >
        <Input
          {...fieldAria("author", err("author"), true)}
          defaultValue={defaultAuthor}
          maxLength={191}
          required
        />
      </Field>
      <Field name="description" label={t("description")} error={err("description")} className="sm:col-span-2">
        <Textarea {...fieldAria("description", err("description"))} rows={2} />
      </Field>
      <Field
        name="dockerImage"
        label={t("dockerImage")}
        hint={t("dockerImageHint")}
        error={err("dockerImage")}
        className="sm:col-span-2"
      >
        <Input
          {...fieldAria("dockerImage", err("dockerImage"), true)}
          className="font-mono"
          placeholder="ghcr.io/parkervcp/yolks:java_21"
          spellCheck={false}
          required
        />
      </Field>
      <Field
        name="startup"
        label={t("startup")}
        hint={t("startupHint")}
        error={err("startup")}
        className="sm:col-span-2"
      >
        <Textarea
          {...fieldAria("startup", err("startup"), true)}
          className="font-mono"
          rows={2}
          spellCheck={false}
          required
        />
      </Field>
      <Field
        name="stopCommand"
        label={t("stopCommand")}
        hint={t("stopCommandHint")}
        error={err("stopCommand")}
      >
        <Input
          {...fieldAria("stopCommand", err("stopCommand"), true)}
          className="font-mono"
          defaultValue="stop"
          maxLength={191}
          required
        />
      </Field>
      <DialogFooter className="sm:col-span-2">
        <SubmitButton>{tn("create")}</SubmitButton>
      </DialogFooter>
    </ActionForm>
  );
}

export function CreateEggDialog({
  nests,
  defaultAuthor,
  trigger,
}: {
  nests: NestOption[];
  defaultAuthor: string;
  trigger: ReactNode;
}) {
  const t = useTranslations("admin.eggs");
  const tc = useTranslations("common");
  const [open, setOpen] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>{trigger}</DialogTrigger>
      <DialogContent closeLabel={tc("close")} className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{t("new")}</DialogTitle>
          <DialogDescription>{t("newDescription")}</DialogDescription>
        </DialogHeader>
        {open ? <CreateEggForm nests={nests} defaultAuthor={defaultAuthor} /> : null}
      </DialogContent>
    </Dialog>
  );
}
