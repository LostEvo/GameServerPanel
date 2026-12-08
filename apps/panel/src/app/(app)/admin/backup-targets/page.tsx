import type { Metadata } from "next";
import Link from "next/link";
import type { Route } from "next";
import { getLocale, getTranslations } from "next-intl/server";
import { ArchiveIcon, PlusIcon } from "lucide-react";
import { formatBytes } from "@gsp/shared";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { PageHeader } from "@/components/ui/page-header";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { requireAdminPermission } from "@/server/auth/guards";
import { listBackupTargets } from "@/server/services/backup-targets";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("admin.backupTargets");
  return { title: t("title") };
}

export default async function BackupTargetsPage() {
  await requireAdminPermission("backup-targets.manage");
  const [t, locale, targets] = await Promise.all([
    getTranslations("admin.backupTargets"),
    getLocale(),
    listBackupTargets(),
  ]);
  return (
    <>
      <PageHeader
        title={t("title")}
        description={t("description")}
        actions={
          <Link href="/admin/backup-targets/new" className={buttonVariants({ variant: "primary" })}>
            <PlusIcon />
            {t("new")}
          </Link>
        }
      />
      <Card>
        {targets.length === 0 ? (
          <EmptyState icon={ArchiveIcon} title={t("empty")} description={t("emptyDescription")} />
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("columns.target")}</TableHead>
                <TableHead>{t("columns.state")}</TableHead>
                <TableHead>{t("columns.retention")}</TableHead>
                <TableHead className="text-right">{t("columns.backups")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {targets.map((target) => (
                <TableRow key={target.id}>
                  <TableCell>
                    <Link href={`/admin/backup-targets/${target.id}` as Route} className="group block">
                      <span className="flex items-center gap-2 font-medium text-fg group-hover:text-accent">
                        {target.name}
                        {target.isDefault ? <Badge tone="accent">{t("default")}</Badge> : null}
                      </span>
                      <span className="data block text-xs text-fg-faint">
                        {t(`types.${target.type}`)}
                        {target.summary ? ` · ${target.summary}` : ""}
                      </span>
                    </Link>
                  </TableCell>
                  <TableCell>
                    {target.ready ? (
                      <Badge tone="positive">{t("ready")}</Badge>
                    ) : (
                      <Badge tone="warning">{t("notReady")}</Badge>
                    )}
                  </TableCell>
                  <TableCell className="text-sm text-fg-muted">
                    {target.retentionCount === null && target.retentionDays === null
                      ? t("retentionNone")
                      : [
                          target.retentionCount !== null
                            ? t("retentionCountShort", { count: target.retentionCount })
                            : null,
                          target.retentionDays !== null
                            ? t("retentionDaysShort", { days: target.retentionDays })
                            : null,
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                  </TableCell>
                  <TableCell className="data text-right text-fg-muted">
                    {target.backups}
                    <span className="block text-xs text-fg-faint">{formatBytes(target.bytes, locale)}</span>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </Card>
    </>
  );
}
