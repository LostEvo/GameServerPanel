import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getFormatter, getTranslations } from "next-intl/server";
import { ListChecksIcon } from "lucide-react";
import { cronExpression, POWER_ACTIONS, TASKS_PER_SCHEDULE, type TaskInput } from "@gsp/shared";
import { AutoRefresh } from "@/components/ui/auto-refresh";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { DescriptionList } from "@/components/ui/description-list";
import { EmptyState } from "@/components/ui/empty-state";
import { Notice } from "@/components/ui/notice";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { POWER_PERMISSIONS } from "@/lib/server-state";
import { canServer, requireServerAccess } from "@/server/auth/server-access";
import { selectableBackupTargets } from "@/server/services/backup-targets";
import { getSchedule, taskPermission } from "@/server/services/schedules";
import { AddTaskButton } from "../add-task-button";
import { RunStatus } from "../run-status";
import { ScheduleActions } from "../schedule-actions";
import { ScheduleForm } from "../schedule-form";
import type { AllowedTasks } from "../task-dialog";
import { TaskRowActions } from "../task-row-actions";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("servers.schedules");
  return { title: t("title") };
}

export default async function SchedulePage({ params }: { params: Promise<{ shortId: string; id: string }> }) {
  const { shortId, id } = await params;
  const access = await requireServerAccess(shortId);
  const schedule = canServer(access, "schedule.read") ? await getSchedule(access, id) : null;
  if (!schedule) {
    notFound();
  }
  const [t, tp, format, targets] = await Promise.all([
    getTranslations("servers.schedules"),
    getTranslations("servers.power"),
    getFormatter(),
    selectableBackupTargets(),
  ]);
  const canUpdate = canServer(access, "schedule.update");
  const allowed: AllowedTasks = {
    command: canServer(access, "control.console.write"),
    power: POWER_ACTIONS.filter((action) => canServer(access, POWER_PERMISSIONS[action])),
    backup: canServer(access, "backup.create"),
  };
  const canAddTask =
    canUpdate &&
    (allowed.command || allowed.power.length > 0 || allowed.backup) &&
    schedule.tasks.length < TASKS_PER_SCHEDULE;
  const targetNames = new Map(targets.map((target) => [target.id, target.name]));
  const dateTime = (value: Date) => format.dateTime(value, { dateStyle: "medium", timeStyle: "short" });

  function describe(task: TaskInput | null) {
    if (!task) {
      return <span className="text-negative">{t("task.invalid")}</span>;
    }
    switch (task.action) {
      case "command":
        return (
          <>
            <span className="text-fg-muted">{t("task.actions.command")}: </span>
            <code className="data break-all text-fg">{task.command}</code>
          </>
        );
      case "power":
        return (
          <>
            <span className="text-fg-muted">{t("task.actions.power")}: </span>
            <span className="text-fg">{tp(task.power)}</span>
          </>
        );
      case "backup":
        return (
          <>
            <span className="text-fg-muted">{t("task.actions.backup")}: </span>
            <span className="text-fg">
              {task.backup.targetId
                ? (targetNames.get(task.backup.targetId) ?? t("task.targetUnavailable"))
                : t("task.defaultTarget")}
            </span>
            {task.backup.ignore.length > 0 ? (
              <span className="block text-xs text-fg-faint">
                {t("task.ignoreCount", { count: task.backup.ignore.length })}
              </span>
            ) : null}
          </>
        );
    }
  }

  return (
    <div className="grid gap-5">
      <AutoRefresh active={schedule.processing || schedule.runRequested} />
      <Card>
        <CardHeader>
          <div className="space-y-0.5">
            <CardTitle>{schedule.name}</CardTitle>
            <CardDescription className="data">{cronExpression(schedule.cron)}</CardDescription>
          </div>
          <ScheduleActions
            shortId={access.server.shortId}
            schedule={{
              id: schedule.id,
              name: schedule.name,
              busy: schedule.processing || schedule.runRequested,
              hasTasks: schedule.tasks.length > 0,
            }}
            canTrigger={canUpdate}
            canDelete={canServer(access, "schedule.delete")}
          />
        </CardHeader>
        <DescriptionList
          items={[
            {
              key: "status",
              label: t("columns.status"),
              value: (
                <span className="flex flex-wrap items-center gap-1.5">
                  <RunStatus schedule={schedule} />
                  {!schedule.enabled ? <Badge>{t("inactive")}</Badge> : null}
                  {schedule.onlyWhenOnline ? <Badge tone="accent">{t("onlyWhenOnlineShort")}</Badge> : null}
                </span>
              ),
            },
            {
              key: "lastRun",
              label: t("columns.lastRun"),
              value: schedule.lastRunAt ? dateTime(schedule.lastRunAt) : "–",
            },
            {
              key: "nextRun",
              label: t("columns.nextRun"),
              value: schedule.nextRunAt ? dateTime(schedule.nextRunAt) : "–",
            },
          ]}
        />
        {schedule.lastRunError && schedule.lastRunStatus !== "ok" ? (
          <CardContent>
            <Notice tone={schedule.lastRunStatus === "skipped" ? "warning" : "negative"}>
              {schedule.lastRunError}
            </Notice>
          </CardContent>
        ) : null}
      </Card>

      <Card>
        <CardHeader>
          <div className="space-y-0.5">
            <CardTitle>{t("tasks")}</CardTitle>
            <CardDescription>
              {t("tasksDescription", { count: schedule.tasks.length, max: TASKS_PER_SCHEDULE })}
            </CardDescription>
          </div>
          {canUpdate ? (
            <AddTaskButton
              shortId={access.server.shortId}
              scheduleId={schedule.id}
              allowed={allowed}
              targets={targets}
              disabled={!canAddTask}
            />
          ) : null}
        </CardHeader>
        {schedule.tasks.length === 0 ? (
          <EmptyState
            icon={ListChecksIcon}
            title={t("task.emptyTitle")}
            description={t("task.emptyDescription")}
          />
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="w-0">#</TableHead>
                <TableHead>{t("task.task")}</TableHead>
                <TableHead>{t("task.offsetShort")}</TableHead>
                {canUpdate ? (
                  <TableHead className="w-0">
                    <span className="sr-only">{t("columns.actions")}</span>
                  </TableHead>
                ) : null}
              </TableRow>
            </TableHeader>
            <TableBody>
              {schedule.tasks.map((task, index) => (
                <TableRow key={task.id}>
                  <TableCell className="data text-fg-faint">{index + 1}</TableCell>
                  <TableCell className="text-sm">
                    {describe(task.task)}
                    {task.continueOnFailure ? (
                      <span className="block pt-0.5">
                        <Badge>{t("task.continuesOnFailure")}</Badge>
                      </span>
                    ) : null}
                  </TableCell>
                  <TableCell className="data text-sm text-fg-muted">
                    {task.timeOffset > 0 ? t("task.seconds", { count: task.timeOffset }) : "–"}
                  </TableCell>
                  {canUpdate ? (
                    <TableCell>
                      <TaskRowActions
                        shortId={access.server.shortId}
                        scheduleId={schedule.id}
                        taskId={task.id}
                        position={index}
                        count={schedule.tasks.length}
                        editable={
                          task.task && canServer(access, taskPermission(task.task))
                            ? {
                                id: task.id,
                                task: task.task,
                                timeOffset: task.timeOffset,
                                continueOnFailure: task.continueOnFailure,
                              }
                            : null
                        }
                        allowed={allowed}
                        targets={targets}
                      />
                    </TableCell>
                  ) : null}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </Card>

      {canUpdate ? (
        <ScheduleForm
          shortId={access.server.shortId}
          schedule={{
            id: schedule.id,
            name: schedule.name,
            cron: schedule.cron,
            enabled: schedule.enabled,
            onlyWhenOnline: schedule.onlyWhenOnline,
          }}
          renderedAt={new Date().toISOString()}
        />
      ) : null}
    </div>
  );
}
