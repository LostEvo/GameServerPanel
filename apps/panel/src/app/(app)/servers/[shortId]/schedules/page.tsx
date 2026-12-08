import type { Metadata } from "next";
import Link from "next/link";
import type { Route } from "next";
import { notFound } from "next/navigation";
import { getFormatter, getTranslations } from "next-intl/server";
import { CalendarClockIcon, PlusIcon } from "lucide-react";
import { cronExpression, SCHEDULES_PER_SERVER } from "@gsp/shared";
import { AutoRefresh } from "@/components/ui/auto-refresh";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { canServer, requireServerAccess } from "@/server/auth/server-access";
import { listSchedules } from "@/server/services/schedules";
import { RunStatus } from "./run-status";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("servers.schedules");
  return { title: t("title") };
}

export default async function ServerSchedulesPage({ params }: { params: Promise<{ shortId: string }> }) {
  const { shortId } = await params;
  const access = await requireServerAccess(shortId);
  if (!canServer(access, "schedule.read")) {
    notFound();
  }
  const [t, format, schedules] = await Promise.all([
    getTranslations("servers.schedules"),
    getFormatter(),
    listSchedules(access),
  ]);
  const base = `/servers/${access.server.shortId}/schedules`;
  const canCreate = canServer(access, "schedule.create") && schedules.length < SCHEDULES_PER_SERVER;
  const dateTime = (value: Date) => format.dateTime(value, { dateStyle: "medium", timeStyle: "short" });

  return (
    <Card>
      <AutoRefresh active={schedules.some((schedule) => schedule.processing || schedule.runRequested)} />
      <CardHeader>
        <div className="space-y-0.5">
          <CardTitle>{t("title")}</CardTitle>
          <CardDescription>
            {t("description", { count: schedules.length, max: SCHEDULES_PER_SERVER })}
          </CardDescription>
        </div>
        {canCreate ? (
          <Link href={`${base}/new` as Route} className={buttonVariants({ variant: "primary", size: "sm" })}>
            <PlusIcon />
            {t("new")}
          </Link>
        ) : null}
      </CardHeader>
      {schedules.length === 0 ? (
        <EmptyState icon={CalendarClockIcon} title={t("emptyTitle")} description={t("emptyDescription")} />
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t("columns.name")}</TableHead>
              <TableHead>{t("columns.cron")}</TableHead>
              <TableHead>{t("columns.lastRun")}</TableHead>
              <TableHead>{t("columns.nextRun")}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {schedules.map((schedule) => (
              <TableRow key={schedule.id}>
                <TableCell>
                  <Link
                    href={`${base}/${schedule.id}` as Route}
                    className="font-medium text-fg hover:text-accent"
                  >
                    {schedule.name}
                  </Link>
                  <span className="flex flex-wrap items-center gap-1.5 pt-0.5 text-xs text-fg-faint">
                    {t("taskCount", { count: schedule.taskCount })}
                    {!schedule.enabled ? <Badge>{t("inactive")}</Badge> : null}
                    {schedule.onlyWhenOnline ? <Badge tone="accent">{t("onlyWhenOnlineShort")}</Badge> : null}
                  </span>
                </TableCell>
                <TableCell className="data text-sm text-fg-muted">{cronExpression(schedule.cron)}</TableCell>
                <TableCell>
                  <div className="grid justify-items-start gap-1">
                    <RunStatus schedule={schedule} />
                    {schedule.lastRunAt ? (
                      <span className="text-xs text-fg-faint">{dateTime(schedule.lastRunAt)}</span>
                    ) : null}
                  </div>
                </TableCell>
                <TableCell className="text-sm text-fg-muted">
                  {schedule.nextRunAt ? dateTime(schedule.nextRunAt) : "–"}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </Card>
  );
}
