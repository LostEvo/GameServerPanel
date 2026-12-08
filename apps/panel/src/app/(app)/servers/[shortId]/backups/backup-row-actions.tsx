"use client";

import { useState, useTransition } from "react";
import { toast } from "sonner";
import { useTranslations } from "next-intl";
import { DownloadIcon, HistoryIcon, LockIcon, LockOpenIcon, Trash2Icon } from "lucide-react";
import { ConfirmAction } from "@/components/form/confirm-action";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { idleState } from "@/lib/action-state";
import { deleteBackupAction, downloadBackupAction, lockBackupAction, restoreBackupAction } from "./actions";

export interface BackupRowPermissions {
  download: boolean;
  restore: boolean;
  delete: boolean;
}

export function BackupRowActions({
  shortId,
  backup,
  permissions,
  busy,
}: {
  shortId: string;
  backup: {
    id: string;
    name: string;
    status: "running" | "successful" | "failed";
    locked: boolean;
    restoring: boolean;
  };
  permissions: BackupRowPermissions;
  /** Ein anderer Auftrag läuft: Zurückspielen ist dann gesperrt */
  busy: boolean;
}) {
  const t = useTranslations("servers.backups");
  const tc = useTranslations("common");
  const [pending, startTransition] = useTransition();
  const [truncate, setTruncate] = useState(false);
  const successful = backup.status === "successful";

  const form = (extra: Record<string, string>) => {
    const data = new FormData();
    data.set("shortId", shortId);
    data.set("id", backup.id);
    for (const [key, value] of Object.entries(extra)) {
      data.set(key, value);
    }
    return data;
  };

  const download = () => {
    startTransition(async () => {
      const result = await downloadBackupAction(idleState, form({}));
      if (result.status === "success" && result.data) {
        window.location.assign(result.data.url);
      } else if (result.status === "error") {
        toast.error(result.message);
      }
    });
  };
  const toggleLock = () => {
    startTransition(async () => {
      const result = await lockBackupAction(idleState, form({ locked: backup.locked ? "0" : "1" }));
      if (result.status === "success") {
        toast.success(result.message);
      } else if (result.status === "error") {
        toast.error(result.message);
      }
    });
  };

  return (
    <div className="flex justify-end gap-1">
      {permissions.download && successful ? (
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={t("download")}
          title={t("download")}
          onClick={download}
          disabled={pending}
        >
          <DownloadIcon />
        </Button>
      ) : null}
      {permissions.restore && successful ? (
        <ConfirmAction
          action={restoreBackupAction}
          hidden={{ shortId, id: backup.id, truncate: truncate ? "1" : "0" }}
          destructive
          title={t("restoreTitle")}
          description={t("restoreDescription", { name: backup.name })}
          confirmLabel={t("restore")}
          cancelLabel={tc("cancel")}
          trigger={
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={t("restore")}
              title={t("restore")}
              disabled={busy || pending}
            >
              <HistoryIcon />
            </Button>
          }
        >
          <div className="flex items-start gap-2.5">
            <Checkbox
              id={`truncate-${backup.id}`}
              checked={truncate}
              onCheckedChange={(checked) => {
                setTruncate(checked === true);
              }}
            />
            <div className="space-y-0.5">
              <Label htmlFor={`truncate-${backup.id}`}>{t("truncate")}</Label>
              <p className="text-xs text-fg-faint">{t("truncateHint")}</p>
            </div>
          </div>
        </ConfirmAction>
      ) : null}
      {permissions.delete && backup.status !== "running" ? (
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={backup.locked ? t("unlock") : t("lock")}
          title={backup.locked ? t("unlock") : t("lock")}
          onClick={toggleLock}
          disabled={pending || backup.restoring}
        >
          {backup.locked ? <LockIcon /> : <LockOpenIcon />}
        </Button>
      ) : null}
      {permissions.delete && !backup.locked ? (
        <ConfirmAction
          action={deleteBackupAction}
          hidden={{ shortId, id: backup.id }}
          destructive
          title={backup.status === "running" ? t("cancelTitle") : t("deleteTitle")}
          description={t("deleteDescription", { name: backup.name })}
          confirmLabel={backup.status === "running" ? t("cancelBackup") : tc("delete")}
          cancelLabel={tc("cancel")}
          trigger={
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={backup.status === "running" ? t("cancelBackup") : tc("delete")}
              title={backup.status === "running" ? t("cancelBackup") : tc("delete")}
              disabled={pending || backup.restoring}
            >
              <Trash2Icon />
            </Button>
          }
        />
      ) : null}
    </div>
  );
}
