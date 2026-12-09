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
import { idleState, type ActionState } from "@/lib/action-state";
import { saveGitRepoAction } from "./actions";

export interface GitRepoFormValues {
  id: string;
  repository: string;
  branch: string;
  path: string;
  source: string;
  hasToken: boolean;
  clean: boolean;
}

/** Dialog zum Verbinden (ohne repo) oder Bearbeiten eines Repositories. */
export function GitRepoDialog({
  shortId,
  repo,
  trigger,
}: {
  shortId: string;
  repo?: GitRepoFormValues;
  trigger: ReactNode;
}) {
  const t = useTranslations("servers.github");
  const tc = useTranslations("common");
  const [open, setOpen] = useState(false);
  const [state, action] = useActionState(async (previous: ActionState, formData: FormData) => {
    const result = await saveGitRepoAction(previous, formData);
    if (result.status === "success") {
      toast.success(result.message);
      setOpen(false);
    }
    return result;
  }, idleState);
  const err = (name: string) => fieldError(state, name);
  const editing = repo !== undefined;
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>{trigger}</DialogTrigger>
      <DialogContent closeLabel={tc("close")}>
        <DialogHeader>
          <DialogTitle>{editing ? t("editTitle") : t("new")}</DialogTitle>
          <DialogDescription>{t("formDescription")}</DialogDescription>
        </DialogHeader>
        <ActionForm action={action} className="grid gap-4">
          <input type="hidden" name="shortId" value={shortId} />
          {editing ? <input type="hidden" name="id" value={repo.id} /> : null}
          <FormStatus state={state} />
          <Field
            name="repository"
            label={t("repository")}
            hint={t("repositoryHint")}
            error={err("repository")}
          >
            <Input
              {...fieldAria("repository", err("repository"), true)}
              className="font-mono"
              defaultValue={repo?.repository}
              placeholder="owner/repository"
              maxLength={300}
              autoComplete="off"
              spellCheck={false}
              required
              autoFocus
            />
          </Field>
          <Field name="branch" label={t("branch")} hint={t("branchHint")} error={err("branch")}>
            <Input
              {...fieldAria("branch", err("branch"), true)}
              className="font-mono"
              defaultValue={repo?.branch}
              placeholder="main"
              maxLength={255}
              autoComplete="off"
              spellCheck={false}
            />
          </Field>
          <Field name="source" label={t("source")} hint={t("sourceHint")} error={err("source")}>
            <Input
              {...fieldAria("source", err("source"), true)}
              className="font-mono"
              defaultValue={repo?.source ? `/${repo.source}` : undefined}
              placeholder={t("sourcePlaceholder")}
              maxLength={255}
              autoComplete="off"
              spellCheck={false}
            />
          </Field>
          <Field name="path" label={t("path")} hint={t("pathHint")} error={err("path")}>
            <Input
              {...fieldAria("path", err("path"), true)}
              className="font-mono"
              defaultValue={repo ? `/${repo.path}` : undefined}
              placeholder="/garrysmod/addons/mein-addon"
              maxLength={255}
              autoComplete="off"
              spellCheck={false}
              required
            />
          </Field>
          <Field
            name="token"
            label={t("token")}
            hint={editing && repo.hasToken ? t("tokenKeepHint") : t("tokenHint")}
            error={err("token")}
          >
            <Input
              {...fieldAria("token", err("token"), true)}
              type="password"
              className="font-mono"
              placeholder={editing && repo.hasToken ? "••••••••" : "github_pat_…"}
              maxLength={512}
              autoComplete="off"
              spellCheck={false}
            />
          </Field>
          <div className="grid gap-0 divide-y divide-line">
            <ToggleRow
              name="clean"
              label={t("clean")}
              description={t("cleanHint")}
              defaultChecked={repo?.clean ?? false}
              error={err("clean")}
            />
            {editing && repo.hasToken ? (
              <ToggleRow
                name="removeToken"
                label={t("removeToken")}
                description={t("removeTokenHint")}
                defaultChecked={false}
              />
            ) : null}
          </div>
          <DialogFooter>
            <SubmitButton>{editing ? tc("save") : t("connect")}</SubmitButton>
          </DialogFooter>
        </ActionForm>
      </DialogContent>
    </Dialog>
  );
}
