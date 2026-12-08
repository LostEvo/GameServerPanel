"use client";

import { useActionState, useState } from "react";
import { toast } from "sonner";
import { useTranslations } from "next-intl";
import { PlusIcon } from "lucide-react";
import { ActionForm } from "@/components/form/action-form";
import { Field, fieldAria } from "@/components/form/field";
import { FormStatus, fieldError } from "@/components/form/form-status";
import { SubmitButton } from "@/components/form/submit-button";
import { ToggleRow } from "@/components/form/toggle-row";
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
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { idleState, type ActionState } from "@/lib/action-state";
import { createBackupAction } from "./actions";

function CreateBackupForm({
  shortId,
  targets,
  canLock,
  onDone,
}: {
  shortId: string;
  targets: { id: string; name: string; isDefault: boolean }[];
  canLock: boolean;
  onDone: () => void;
}) {
  const t = useTranslations("servers.backups");
  const [state, action] = useActionState(async (previous: ActionState, formData: FormData) => {
    const result = await createBackupAction(previous, formData);
    if (result.status === "success") {
      toast.success(result.message);
      onDone();
    }
    return result;
  }, idleState);
  const err = (name: string) => fieldError(state, name);
  const fallback = targets.find((target) => target.isDefault) ?? targets[0];
  return (
    <ActionForm action={action} className="grid gap-4">
      <input type="hidden" name="shortId" value={shortId} />
      <FormStatus state={state} />
      <Field name="name" label={t("name")} hint={t("nameHint")} error={err("name")}>
        <Input {...fieldAria("name", err("name"), true)} maxLength={191} autoFocus />
      </Field>
      {targets.length > 1 ? (
        <Field name="targetId" label={t("target")}>
          <Select name="targetId" defaultValue={fallback?.id}>
            <SelectTrigger id="targetId">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {targets.map((target) => (
                <SelectItem key={target.id} value={target.id}>
                  {target.isDefault ? t("targetDefault", { name: target.name }) : target.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
      ) : (
        <input type="hidden" name="targetId" value={fallback?.id ?? ""} />
      )}
      <Field name="ignore" label={t("ignore")} hint={t("ignoreHint")} error={err("ignore")}>
        <Textarea
          {...fieldAria("ignore", err("ignore"), true)}
          rows={4}
          spellCheck={false}
          className="font-mono text-xs"
          placeholder={"*.log\ncache/"}
        />
      </Field>
      {canLock ? (
        <ToggleRow name="locked" label={t("lock")} description={t("lockHint")} defaultChecked={false} />
      ) : null}
      <DialogFooter>
        <SubmitButton>{t("create")}</SubmitButton>
      </DialogFooter>
    </ActionForm>
  );
}

export function CreateBackupDialog({
  shortId,
  targets,
  canLock,
  disabled,
}: {
  shortId: string;
  targets: { id: string; name: string; isDefault: boolean }[];
  canLock: boolean;
  disabled: boolean;
}) {
  const t = useTranslations("servers.backups");
  const tc = useTranslations("common");
  const [open, setOpen] = useState(false);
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
        {open ? (
          <CreateBackupForm
            shortId={shortId}
            targets={targets}
            canLock={canLock}
            onDone={() => {
              setOpen(false);
            }}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
