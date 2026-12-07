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
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { idleState, type ActionState } from "@/lib/action-state";
import { importEggAction } from "./actions";
import type { NestOption } from "./create-egg-dialog";

type Source = "file" | "text";

function ImportForm({
  nests,
  target,
  onUpdated,
}: {
  nests: NestOption[];
  target: { id: string; name: string } | null;
  onUpdated: () => void;
}) {
  const t = useTranslations("admin.eggs.import");
  const [source, setSource] = useState<Source>("file");
  const [state, action] = useActionState(async (previous: ActionState, formData: FormData) => {
    const result = await importEggAction(previous, formData);
    if (result.status === "success") {
      toast.success(result.message);
      onUpdated();
    }
    return result;
  }, idleState);
  const err = (name: string) => fieldError(state, name);
  return (
    <ActionForm action={action} className="grid gap-4">
      {target ? <input type="hidden" name="targetEggId" value={target.id} /> : null}
      <FormStatus state={state} />
      {target ? null : (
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
      )}
      <Tabs
        value={source}
        onValueChange={(value) => {
          setSource(value === "text" ? "text" : "file");
        }}
      >
        <TabsList>
          <TabsTrigger value="file">{t("sourceFile")}</TabsTrigger>
          <TabsTrigger value="text">{t("sourceText")}</TabsTrigger>
        </TabsList>
        <TabsContent value="file" className="pt-3">
          <Field
            name="file"
            label={t("file")}
            hint={t("fileHint")}
            error={source === "file" ? err("file") : undefined}
          >
            <Input
              {...fieldAria("file", source === "file" ? err("file") : undefined, true)}
              type="file"
              accept="application/json,.json"
              disabled={source !== "file"}
              className="file:mr-3 file:border-0 file:bg-transparent file:text-sm file:text-fg"
            />
          </Field>
        </TabsContent>
        <TabsContent value="text" className="pt-3">
          <Field
            name="text"
            label={t("text")}
            hint={t("textHint")}
            error={source === "text" ? err("file") : undefined}
          >
            <Textarea
              {...fieldAria("text", source === "text" ? err("file") : undefined, true)}
              className="font-mono text-xs"
              rows={10}
              spellCheck={false}
              disabled={source !== "text"}
            />
          </Field>
        </TabsContent>
      </Tabs>
      {target ? <p className="text-xs text-fg-muted">{t("updateNotice", { name: target.name })}</p> : null}
      <DialogFooter>
        <SubmitButton>{target ? t("submitUpdate") : t("submit")}</SubmitButton>
      </DialogFooter>
    </ActionForm>
  );
}

/** Import einer Egg-Datei (Pterodactyl oder Pelican) als neues Egg oder als Aktualisierung von `target`. */
export function ImportEggDialog({
  nests,
  target,
  trigger,
}: {
  nests: NestOption[];
  target: { id: string; name: string } | null;
  trigger: ReactNode;
}) {
  const t = useTranslations("admin.eggs.import");
  const tc = useTranslations("common");
  const [open, setOpen] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>{trigger}</DialogTrigger>
      <DialogContent closeLabel={tc("close")} className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{target ? t("titleUpdate", { name: target.name }) : t("title")}</DialogTitle>
          <DialogDescription>{t("description")}</DialogDescription>
        </DialogHeader>
        {open ? (
          <ImportForm
            nests={nests}
            target={target}
            onUpdated={() => {
              setOpen(false);
            }}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
