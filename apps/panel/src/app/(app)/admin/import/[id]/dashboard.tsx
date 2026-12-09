"use client";

import { useEffect } from "react";
import type { Route } from "next";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useFormatter, useLocale, useTranslations } from "next-intl";
import { ArrowLeftIcon, FolderInputIcon, RefreshCwIcon } from "lucide-react";
import { formatBytes } from "@gsp/shared";
import { ConfirmAction } from "@/components/form/confirm-action";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Notice } from "@/components/ui/notice";
import { Progress } from "@/components/ui/progress";
import { StatTile } from "@/components/ui/stat-tile";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { ImportDashboard, ImportDashboardRow, ImportPanel } from "@/server/services/pelican-import";
import { completeImportAction, moveFilesAction } from "../actions";
import { withPanelValues } from "../panel-label";

/** Während Dateien verschoben werden, fragt die Seite häufiger nach. */
const BUSY_REFRESH_MS = 2000;
const IDLE_REFRESH_MS = 15_000;

type FileState = "unknown" | "deleted" | "waiting" | "moving" | "imported" | "reverting" | "failed" | "done";

function fileState(row: ImportDashboardRow, completed: boolean): FileState {
  if (row.serverId === null) {
    return "deleted";
  }
  if (!row.daemon) {
    return "unknown";
  }
  switch (row.daemon.state) {
    case "moving":
      return "moving";
    case "reverting":
      return "reverting";
    case "imported":
      return "imported";
    case "failed":
      return "failed";
    case "none":
      return completed || row.panelStatus !== "importing" ? "done" : "waiting";
  }
}

const FILE_STATE_TONE: Record<FileState, "neutral" | "info" | "positive" | "warning" | "negative"> = {
  unknown: "negative",
  deleted: "neutral",
  waiting: "neutral",
  moving: "info",
  imported: "positive",
  reverting: "info",
  failed: "negative",
  done: "positive",
};

function RowActions({
  runId,
  row,
  running,
  panel,
}: {
  runId: string;
  row: ImportDashboardRow;
  running: boolean;
  panel: ImportPanel;
}) {
  const t = withPanelValues(useTranslations("admin.import.dashboard"), panel);
  const tc = useTranslations("common");
  if (!running || !row.serverId || !row.daemon) {
    return null;
  }
  const { state, direction } = row.daemon;
  const canImport =
    row.panelStatus === "importing" &&
    (state === "none" || (state === "failed" && direction === "import")) &&
    row.daemon.source.exists;
  const canRevert = state === "imported" || (state === "failed" && direction === "revert");
  const containerRunning = row.daemon.source.container === "running";
  return (
    <div className="flex flex-wrap justify-end gap-2">
      {canImport ? (
        <ConfirmAction
          action={moveFilesAction}
          hidden={{ runId, serverId: row.serverId, direction: "import" }}
          title={t("import", { name: row.name })}
          description={t("importDescription", { path: row.daemon.source.path })}
          confirmLabel={state === "failed" ? t("retry") : t("importShort")}
          cancelLabel={tc("cancel")}
          trigger={
            <Button size="sm" variant="primary" disabled={containerRunning}>
              <FolderInputIcon />
              {state === "failed" ? t("retry") : t("importShort")}
            </Button>
          }
        />
      ) : null}
      {canRevert ? (
        <ConfirmAction
          action={moveFilesAction}
          hidden={{ runId, serverId: row.serverId, direction: "revert" }}
          title={t("revert", { name: row.name })}
          description={t("revertDescription")}
          confirmLabel={t("revertShort")}
          cancelLabel={tc("cancel")}
          destructive
          trigger={
            <Button size="sm" variant="ghost">
              <ArrowLeftIcon />
              {t("revertShort")}
            </Button>
          }
        />
      ) : null}
    </div>
  );
}

/** Übersicht nach dem Übernehmen: Dateien je Server aus Pelican holen, zurückgeben, Lauf abschließen. */
export function ImportDashboardView({ dashboard }: { dashboard: ImportDashboard }) {
  const t = withPanelValues(useTranslations("admin.import.dashboard"), dashboard.panel);
  const tc = useTranslations("common");
  const tStatus = useTranslations("servers.states");
  const format = useFormatter();
  const locale = useLocale();
  const router = useRouter();
  const running = dashboard.status === "RUNNING";
  const completed = dashboard.status === "COMPLETED";
  const busy = dashboard.rows.some(
    (row) => row.daemon?.state === "moving" || row.daemon?.state === "reverting",
  );

  useEffect(() => {
    if (!running) {
      return;
    }
    const timer = setInterval(
      () => {
        router.refresh();
      },
      busy ? BUSY_REFRESH_MS : IDLE_REFRESH_MS,
    );
    return () => {
      clearInterval(timer);
    };
  }, [busy, running, router]);

  const { summary } = dashboard;
  const imported = dashboard.rows.filter((row) => {
    const state = fileState(row, completed);
    return state === "imported" || state === "done";
  }).length;

  return (
    <div className="grid gap-5">
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <StatTile
          label={t("servers")}
          value={summary.servers}
          sub={t("filesImported", { count: imported })}
        />
        <StatTile
          label={t("users")}
          value={summary.usersCreated}
          sub={t("usersMatched", { count: summary.usersMatched })}
        />
        <StatTile label={t("passwords")} value={summary.usersWithPassword} />
        <StatTile
          label={t("eggs")}
          value={summary.eggsCreated}
          sub={t("allocations", { count: summary.allocationsCreated })}
        />
      </div>

      {running ? (
        <Notice tone="info" title={t("howTo")}>
          {t("howToBody")}
        </Notice>
      ) : null}
      {completed && dashboard.completedAt ? (
        <Notice
          tone="positive"
          title={t("completedAt", {
            date: format.dateTime(new Date(dashboard.completedAt), {
              dateStyle: "medium",
              timeStyle: "short",
            }),
          })}
        >
          {t("completedBody")}
        </Notice>
      ) : null}

      <Card>
        <CardHeader className="flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-0.5">
            <CardTitle>{t("title")}</CardTitle>
            <CardDescription>{t("description")}</CardDescription>
          </div>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => {
              router.refresh();
            }}
          >
            <RefreshCwIcon />
            {t("refresh")}
          </Button>
        </CardHeader>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t("server")}</TableHead>
              <TableHead>{t("panelStatus")}</TableHead>
              <TableHead>{t("files")}</TableHead>
              <TableHead>{t("pelican")}</TableHead>
              <TableHead className="w-0">
                <span className="sr-only">{t("actions")}</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {dashboard.rows.map((row) => {
              const state = fileState(row, completed);
              const daemon = row.daemon;
              const percent =
                daemon && daemon.bytesTotal > 0
                  ? Math.round((daemon.bytesDone / daemon.bytesTotal) * 100)
                  : 0;
              return (
                <TableRow key={row.pelicanId}>
                  <TableCell className="align-top">
                    {row.serverId ? (
                      <Link
                        href={`/admin/servers/${row.serverId}` as Route}
                        className="font-medium text-fg hover:text-accent"
                      >
                        {row.name}
                      </Link>
                    ) : (
                      <span className="font-medium text-fg-muted">{row.name}</span>
                    )}
                    <p className="data text-xs text-fg-faint">{row.uuid}</p>
                    {row.nodeName ? <p className="text-xs text-fg-faint">{row.nodeName}</p> : null}
                  </TableCell>
                  <TableCell className="align-top">
                    {row.serverId ? (
                      <Badge
                        tone={
                          row.panelStatus === null
                            ? "positive"
                            : row.panelStatus === "importing"
                              ? "info"
                              : "warning"
                        }
                      >
                        {row.panelStatus === null ? t("released") : tStatus(row.panelStatus)}
                      </Badge>
                    ) : (
                      <Badge>{t("deleted")}</Badge>
                    )}
                    {row.pelicanSuspended ? (
                      <p className="mt-1 text-xs text-fg-faint">{t("pelicanSuspended")}</p>
                    ) : null}
                  </TableCell>
                  <TableCell className="min-w-56 align-top">
                    <Badge tone={FILE_STATE_TONE[state]}>{t(`fileStates.${state}`)}</Badge>
                    {daemon && (state === "moving" || state === "reverting") ? (
                      <div className="mt-2 space-y-1">
                        <Progress
                          value={percent}
                          warnAt={101}
                          dangerAt={101}
                          aria-label={t(`fileStates.${state}`)}
                        />
                        <p className="data text-xs text-fg-faint">
                          {formatBytes(daemon.bytesDone, locale)} / {formatBytes(daemon.bytesTotal, locale)}
                          {daemon.method ? ` · ${t(`methods.${daemon.method}`)}` : ""}
                        </p>
                      </div>
                    ) : null}
                    {daemon?.error ? <p className="mt-1 text-xs text-negative">{daemon.error}</p> : null}
                    {row.failure ? (
                      <p className="mt-1 text-xs text-negative">
                        {t("daemonFailure", { message: row.failure.code ?? row.failure.message })}
                      </p>
                    ) : null}
                  </TableCell>
                  <TableCell className="align-top text-xs text-fg-muted">
                    {daemon ? (
                      <>
                        <p>{t(`containers.${daemon.source.container}`)}</p>
                        <p className="text-fg-faint">
                          {daemon.source.exists ? t("sourcePresent") : t("sourceMissing")}
                        </p>
                      </>
                    ) : (
                      "–"
                    )}
                  </TableCell>
                  <TableCell className="align-top">
                    <RowActions runId={dashboard.id} row={row} running={running} panel={dashboard.panel} />
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </Card>

      {running ? (
        <Card>
          <CardHeader>
            <div className="space-y-0.5">
              <CardTitle>{t("completeTitle")}</CardTitle>
              <CardDescription>{t("completeDescription")}</CardDescription>
            </div>
          </CardHeader>
          <CardContent>
            {dashboard.completable ? null : <p className="text-sm text-fg-muted">{t("notCompletable")}</p>}
          </CardContent>
          <CardFooter>
            <ConfirmAction
              action={completeImportAction}
              hidden={{ runId: dashboard.id }}
              title={t("complete")}
              description={t("completeConfirm")}
              confirmLabel={t("complete")}
              cancelLabel={tc("cancel")}
              trigger={
                <Button variant="primary" disabled={!dashboard.completable || busy}>
                  {t("complete")}
                </Button>
              }
            />
          </CardFooter>
        </Card>
      ) : null}
    </div>
  );
}
