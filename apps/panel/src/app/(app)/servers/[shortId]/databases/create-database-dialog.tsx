"use client";

import { useActionState, useState } from "react";
import { toast } from "sonner";
import { useTranslations } from "next-intl";
import { PlusIcon } from "lucide-react";
import { DATABASE_SUFFIX_MAX } from "@gsp/shared";
import { ActionForm } from "@/components/form/action-form";
import { Field, fieldAria } from "@/components/form/field";
import { FormStatus, fieldError } from "@/components/form/form-status";
import { SubmitButton } from "@/components/form/submit-button";
import { Button } from "@/components/ui/button";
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
import { idleState, type ActionState } from "@/lib/action-state";
import { createDatabaseAction } from "./actions";

export function CreateDatabaseDialog({
  shortId,
  prefix,
  disabled,
}: {
  shortId: string;
  /** Präfix, den das Panel vor den Namen setzt */
  prefix: string;
  disabled: boolean;
}) {
  const t = useTranslations("servers.databases");
  const tc = useTranslations("common");
  const [open, setOpen] = useState(false);
  const [state, action] = useActionState(async (previous: ActionState, formData: FormData) => {
    const result = await createDatabaseAction(previous, formData);
    if (result.status === "success") {
      toast.success(result.message);
      setOpen(false);
    }
    return result;
  }, idleState);
  const err = (name: string) => fieldError(state, name);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="primary" size="sm" disabled={disabled}>
          <PlusIcon />
          {t("new")}
        </Button>
      </DialogTrigger>
      <DialogContent closeLabel={tc("close")}>
        <DialogHeader>
          <DialogTitle>{t("new")}</DialogTitle>
          <DialogDescription>{t("newDescription")}</DialogDescription>
        </DialogHeader>
        <ActionForm action={action} className="grid gap-4">
          <input type="hidden" name="shortId" value={shortId} />
          <FormStatus state={state} />
          <Field name="name" label={t("name")} hint={t("nameHint", { prefix })} error={err("name")}>
            <div className="flex items-center gap-0">
              <span className="data flex h-9 items-center rounded-l-md border border-r-0 border-line bg-sunken px-2.5 text-xs text-fg-faint">
                {prefix}
              </span>
              <Input
                {...fieldAria("name", err("name"), true)}
                className="rounded-l-none font-mono"
                maxLength={DATABASE_SUFFIX_MAX}
                pattern="[A-Za-z0-9_]+"
                autoComplete="off"
                spellCheck={false}
                required
                autoFocus
              />
            </div>
          </Field>
          <Field name="remote" label={t("remote")} hint={t("remoteHint")} error={err("remote")}>
            <Input
              {...fieldAria("remote", err("remote"), true)}
              className="font-mono"
              defaultValue="%"
              maxLength={191}
              autoComplete="off"
              spellCheck={false}
            />
          </Field>
          <DialogFooter>
            <SubmitButton>{t("create")}</SubmitButton>
          </DialogFooter>
        </ActionForm>
      </DialogContent>
    </Dialog>
  );
}
