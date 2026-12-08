"use client";

import { useTransition } from "react";
import { toast } from "sonner";
import { useTranslations } from "next-intl";
import { PlayIcon, Trash2Icon } from "lucide-react";
import { ConfirmAction } from "@/components/form/confirm-action";
import { Button } from "@/components/ui/button";
import { idleState } from "@/lib/action-state";
import { deleteScheduleAction, triggerScheduleAction } from "./actions";

export function ScheduleActions({
  shortId,
  schedule,
  canTrigger,
  canDelete,
}: {
  shortId: string;
  schedule: { id: string; name: string; busy: boolean; hasTasks: boolean };
  canTrigger: boolean;
  canDelete: boolean;
}) {
  const t = useTranslations("servers.schedules");
  const tc = useTranslations("common");
  const [pending, startTransition] = useTransition();

  const trigger = () => {
    const data = new FormData();
    data.set("shortId", shortId);
    data.set("id", schedule.id);
    startTransition(async () => {
      const result = await triggerScheduleAction(idleState, data);
      if (result.status === "success") {
        toast.success(result.message);
      } else if (result.status === "error") {
        toast.error(result.message);
      }
    });
  };

  return (
    <div className="flex flex-wrap gap-2">
      {canTrigger ? (
        <Button
          variant="secondary"
          size="sm"
          onClick={trigger}
          disabled={pending || schedule.busy || !schedule.hasTasks}
          title={schedule.hasTasks ? undefined : t("errors.no_tasks")}
        >
          <PlayIcon />
          {t("runNow")}
        </Button>
      ) : null}
      {canDelete ? (
        <ConfirmAction
          action={deleteScheduleAction}
          hidden={{ shortId, id: schedule.id }}
          destructive
          title={t("deleteTitle")}
          description={t("deleteDescription", { name: schedule.name })}
          confirmLabel={tc("delete")}
          cancelLabel={tc("cancel")}
          trigger={
            <Button variant="danger" size="sm">
              <Trash2Icon />
              {tc("delete")}
            </Button>
          }
        />
      ) : null}
    </div>
  );
}
