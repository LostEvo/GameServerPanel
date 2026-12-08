"use client";

import { useTranslations } from "next-intl";
import { PencilIcon, Trash2Icon } from "lucide-react";
import { ConfirmAction } from "@/components/form/confirm-action";
import { Button } from "@/components/ui/button";
import { deleteGitRepoAction } from "./actions";
import { GitRepoDialog, type GitRepoFormValues } from "./git-repo-dialog";

export function GitRepoActions({
  shortId,
  repo,
  permissions,
}: {
  shortId: string;
  repo: GitRepoFormValues;
  permissions: { update: boolean; delete: boolean };
}) {
  const t = useTranslations("servers.github");
  const tc = useTranslations("common");
  return (
    <div className="flex justify-end gap-1">
      {permissions.update ? (
        <GitRepoDialog
          shortId={shortId}
          repo={repo}
          trigger={
            <Button variant="ghost" size="icon-sm" aria-label={t("edit")} title={t("edit")}>
              <PencilIcon />
            </Button>
          }
        />
      ) : null}
      {permissions.delete ? (
        <ConfirmAction
          action={deleteGitRepoAction}
          hidden={{ shortId, id: repo.id }}
          destructive
          title={t("deleteTitle")}
          description={t("deleteDescription", { repository: repo.repository, path: `/${repo.path}` })}
          confirmLabel={t("disconnect")}
          cancelLabel={tc("cancel")}
          trigger={
            <Button variant="ghost" size="icon-sm" aria-label={t("disconnect")} title={t("disconnect")}>
              <Trash2Icon />
            </Button>
          }
        />
      ) : null}
    </div>
  );
}
