import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getFormatter, getLocale, getTranslations } from "next-intl/server";
import { ArchiveIcon, LockIcon } from "lucide-react";
import { formatBytes, formatPercent } from "@gsp/shared";
import { Badge } from "@/components/ui/badge";
import { Card, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { Notice } from "@/components/ui/notice";
import { Progress } from "@/components/ui/progress";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { canServer, requireServerAccess } from "@/server/auth/server-access";
import { selectableBackupTargets } from "@/server/services/backup-targets";
import { listBackups, type BackupRow } from "@/server/services/backups";
import { AutoRefresh } from "@/components/ui/auto-refresh";
import { BackupRowActions } from "./backup-row-actions";
import { CreateBackupDialog } from "./create-backup-dialog";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("servers.backups");
  return { title: t("title") };
}

function StatusBadge({ backup, labels }: { backup: BackupRow; labels: Record<string, string> }) {
  if (backup.restoring) {
    return <Badge tone="info">{labels.restoring}</Badge>;
  }
  switch (backup.status) {
    case "running":
      return <Badge tone="info">{labels.running}</Badge>;
    case "successful":
      return <Badge tone="positive">{labels.successful}</Badge>;
    case "failed":
      return <Badge tone="negative">{labels.failed}</Badge>;
  }
}

export default async function ServerBackupsPage({ params }: { params: Promise<{ shortId: string }> }) {
  const { shortId } = await params;
  const access = await requireServerAccess(shortId);
  if (!canServer(access, "backup.read")) {
    notFound();
  }
  const [t, format, locale, overview, targets] = await Promise.all([
    getTranslations("servers.backups"),
    getFormatter(),
    getLocale(),
    listBackups(access),
    selectableBackupTargets(),
  ]);
  if (!overview) {
    notFound();
  }
  const permissions = {
    download: canServer(access, "backup.download"),
    restore: canServer(access, "backup.restore"),
    delete: canServer(access, "backup.delete"),
  };
  const canCreate = canServer(access, "backup.create");
  const full = overview.used >= overview.limit;
  const labels = {
    running: t("status.running"),
    successful: t("status.successful"),
    failed: t("status.failed"),
    restoring: t("status.restoring"),
  };

  return (
    <div className="grid gap-5">
      <AutoRefresh active={overview.busy} />
      {overview.daemonUnavailable ? <Notice tone="warning">{t("daemonUnavailable")}</Notice> : null}
      {canCreate && overview.limit > 0 && targets.length === 0 ? (
        <Notice tone="warning">{t("noTargets")}</Notice>
      ) : null}
      <Card>
        <CardHeader>
          <div className="space-y-0.5">
            <CardTitle>{t("title")}</CardTitle>
            <CardDescription>
              {overview.limit === 0
                ? t("disabled")
                : t("description", { used: overview.used, limit: overview.limit })}
            </CardDescription>
          </div>
          {canCreate && overview.limit > 0 ? (
            <CreateBackupDialog
              shortId={access.server.shortId}
              targets={targets}
              canLock={permissions.delete}
              disabled={overview.busy || full || targets.length === 0}
            />
          ) : null}
        </CardHeader>
        {overview.backups.length === 0 ? (
          <EmptyState icon={ArchiveIcon} title={t("emptyTitle")} description={t("emptyDescription")} />
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("columns.backup")}</TableHead>
                <TableHead>{t("columns.status")}</TableHead>
                <TableHead className="text-right">{t("columns.size")}</TableHead>
                <TableHead>{t("columns.created")}</TableHead>
                <TableHead className="w-0">
                  <span className="sr-only">{t("columns.actions")}</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {overview.backups.map((backup) => {
                const percent =
                  backup.progress && backup.progress.total > 0
                    ? Math.min(100, (backup.progress.done / backup.progress.total) * 100)
                    : null;
                return (
                  <TableRow key={backup.id}>
                    <TableCell>
                      <span className="flex items-center gap-1.5 font-medium text-fg">
                        {backup.name}
                        {backup.locked ? (
                          <LockIcon className="size-3.5 text-fg-faint" aria-label={t("locked")} />
                        ) : null}
                      </span>
                      <span className="block text-xs text-fg-faint">
                        {backup.target ? backup.target.name : t("targetMissing")}
                      </span>
                      {backup.status === "failed" && backup.error ? (
                        <span className="mt-0.5 block max-w-md text-xs break-words text-negative">
                          {backup.error}
                        </span>
                      ) : null}
                    </TableCell>
                    <TableCell>
                      <div className="grid gap-1">
                        <StatusBadge backup={backup} labels={labels} />
                        {percent !== null ? (
                          <div className="w-28 space-y-0.5">
                            <Progress value={percent} aria-label={t("progress")} />
                            <span className="data text-2xs text-fg-faint">
                              {formatPercent(percent, locale, 0)}
                            </span>
                          </div>
                        ) : null}
                      </div>
                    </TableCell>
                    <TableCell className="data text-right text-fg-muted">
                      {backup.status === "successful" ? formatBytes(backup.bytes, locale) : "–"}
                    </TableCell>
                    <TableCell className="text-sm text-fg-muted">
                      {format.dateTime(backup.createdAt, { dateStyle: "medium", timeStyle: "short" })}
                    </TableCell>
                    <TableCell>
                      <BackupRowActions
                        shortId={access.server.shortId}
                        backup={{
                          id: backup.id,
                          name: backup.name,
                          status: backup.status,
                          locked: backup.locked,
                          restoring: backup.restoring,
                        }}
                        permissions={permissions}
                        busy={overview.busy}
                      />
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        )}
      </Card>
    </div>
  );
}
