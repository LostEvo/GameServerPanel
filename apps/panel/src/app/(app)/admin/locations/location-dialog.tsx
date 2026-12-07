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
import { saveLocationAction } from "./actions";

function LocationForm({
  location,
  onSaved,
}: {
  location: { id: string; short: string; description: string } | null;
  onSaved: () => void;
}) {
  const t = useTranslations("admin.locations");
  const tc = useTranslations("common");
  const [state, action] = useActionState(async (previous: ActionState, formData: FormData) => {
    const result = await saveLocationAction(previous, formData);
    if (result.status === "success") {
      toast.success(result.message);
      onSaved();
    }
    return result;
  }, idleState);
  const shortError = fieldError(state, "short");
  const descriptionError = fieldError(state, "description");
  return (
    <ActionForm action={action} className="grid gap-4">
      {location ? <input type="hidden" name="id" value={location.id} /> : null}
      <FormStatus state={state} />
      <Field name="short" label={t("short")} hint={t("shortHint")} error={shortError}>
        <Input
          {...fieldAria("short", shortError, true)}
          defaultValue={location?.short}
          maxLength={32}
          required
          autoFocus
        />
      </Field>
      <Field name="description" label={t("descriptionLabel")} error={descriptionError}>
        <Textarea
          {...fieldAria("description", descriptionError)}
          defaultValue={location?.description}
          maxLength={255}
          rows={2}
        />
      </Field>
      <DialogFooter>
        <SubmitButton>{location ? tc("save") : t("create")}</SubmitButton>
      </DialogFooter>
    </ActionForm>
  );
}

/** Dialog zum Anlegen bzw. Bearbeiten eines Standorts. */
export function LocationDialog({
  location,
  trigger,
}: {
  location: { id: string; short: string; description: string } | null;
  trigger: ReactNode;
}) {
  const t = useTranslations("admin.locations");
  const tc = useTranslations("common");
  const [open, setOpen] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>{trigger}</DialogTrigger>
      <DialogContent closeLabel={tc("close")}>
        <DialogHeader>
          <DialogTitle>{location ? t("edit") : t("new")}</DialogTitle>
          <DialogDescription>{t("dialogDescription")}</DialogDescription>
        </DialogHeader>
        {open ? (
          <LocationForm
            location={location}
            onSaved={() => {
              setOpen(false);
            }}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
