"use client";

import { useTransition } from "react";
import { toast } from "sonner";
import { useTranslations } from "next-intl";
import { ArrowDownIcon, ArrowUpIcon, PencilIcon, Trash2Icon } from "lucide-react";
import { ConfirmAction } from "@/components/form/confirm-action";
import { Button } from "@/components/ui/button";
import { idleState } from "@/lib/action-state";
import { deleteTaskAction, moveTaskAction } from "./actions";
import { TaskDialog, type AllowedTasks, type TaskDialogTask } from "./task-dialog";

export function TaskRowActions({
  shortId,
  scheduleId,
  taskId,
  position,
  count,
  editable,
  allowed,
  targets,
}: {
  shortId: string;
  scheduleId: string;
  taskId: string;
  position: number;
  count: number;
  /** null: Aufgabe darf nicht bearbeitet werden (fehlendes Recht oder unlesbarer Inhalt) */
  editable: TaskDialogTask | null;
  allowed: AllowedTasks;
  targets: { id: string; name: string; isDefault: boolean }[];
}) {
  const t = useTranslations("servers.schedules");
  const tc = useTranslations("common");
  const [pending, startTransition] = useTransition();

  const move = (direction: "up" | "down") => {
    const data = new FormData();
    data.set("shortId", shortId);
    data.set("scheduleId", scheduleId);
    data.set("taskId", taskId);
    data.set("direction", direction);
    startTransition(async () => {
      const result = await moveTaskAction(idleState, data);
      if (result.status === "error") {
        toast.error(result.message);
      }
    });
  };

  return (
    <div className="flex justify-end gap-1">
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label={t("task.moveUp")}
        title={t("task.moveUp")}
        disabled={pending || position === 0}
        onClick={() => {
          move("up");
        }}
      >
        <ArrowUpIcon />
      </Button>
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label={t("task.moveDown")}
        title={t("task.moveDown")}
        disabled={pending || position === count - 1}
        onClick={() => {
          move("down");
        }}
      >
        <ArrowDownIcon />
      </Button>
      {editable ? (
        <TaskDialog
          shortId={shortId}
          scheduleId={scheduleId}
          task={editable}
          allowed={allowed}
          targets={targets}
          trigger={
            <Button variant="ghost" size="icon-sm" aria-label={t("task.edit")} title={t("task.edit")}>
              <PencilIcon />
            </Button>
          }
        />
      ) : null}
      <ConfirmAction
        action={deleteTaskAction}
        hidden={{ shortId, scheduleId, taskId }}
        destructive
        title={t("task.deleteTitle")}
        description={t("task.deleteDescription", { position: position + 1 })}
        confirmLabel={tc("delete")}
        cancelLabel={tc("cancel")}
        trigger={
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={tc("delete")}
            title={tc("delete")}
            disabled={pending}
          >
            <Trash2Icon />
          </Button>
        }
      />
    </div>
  );
}
