"use client";

import { useTranslations } from "next-intl";
import { PlusIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { TaskDialog, type AllowedTasks } from "./task-dialog";

export function AddTaskButton({
  shortId,
  scheduleId,
  allowed,
  targets,
  disabled,
}: {
  shortId: string;
  scheduleId: string;
  allowed: AllowedTasks;
  targets: { id: string; name: string; isDefault: boolean }[];
  disabled: boolean;
}) {
  const t = useTranslations("servers.schedules");
  return (
    <TaskDialog
      shortId={shortId}
      scheduleId={scheduleId}
      task={null}
      allowed={allowed}
      targets={targets}
      trigger={
        <Button variant="primary" size="sm" disabled={disabled}>
          <PlusIcon />
          {t("task.add")}
        </Button>
      }
    />
  );
}
