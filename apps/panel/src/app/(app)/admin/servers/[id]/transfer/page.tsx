import { notFound } from "next/navigation";
import { getFormatter, getLocale, getTranslations } from "next-intl/server";
import { ArrowRightIcon, XIcon } from "lucide-react";
import { formatBytes, formatPercent } from "@gsp/shared";
import { ConfirmAction } from "@/components/form/confirm-action";
import { AutoRefresh } from "@/components/ui/auto-refresh";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Notice } from "@/components/ui/notice";
import { Progress } from "@/components/ui/progress";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { requireAdminPermission } from "@/server/auth/guards";
import { db } from "@/server/db";
import { getTransferOptions, getTransferOverview, type TransferView } from "@/server/services/transfers";
import { cancelTransferAction } from "../../actions";
import { TransferForm } from "./transfer-form";

const STATUS_TONE = {
  PENDING: "info",
  RUNNING: "info",
  SUCCESS: "positive",
  FAILED: "negative",
} as const satisfies Record<TransferView["status"], string>;

export default async function AdminServerTransferPage({ params }: { params: Promise<{ id: string }> }) {
  await requireAdminPermission("servers.manage");
  const { id } = await params;
  const server = await db().server.findUnique({
    where: { id },
    select: { id: true, name: true, status: true, node: { select: { name: true } } },
  });
  if (!server) {
    notFound();
  }
  const [t, tc, format, locale, overview, options] = await Promise.all([
    getTranslations("admin.servers.transfer"),
    getTranslations("common"),
    getFormatter(),
    getLocale(),
    getTransferOverview(id),
    getTransferOptions(id),
  ]);
  const active = overview.active;
  const percent =
    active?.progress && active.progress.total > 0
      ? Math.min(100, (active.progress.done / active.progress.total) * 100)
      : null;
  const blocked = server.status !== null && server.status !== "suspended" && !active;
  const date = (value: Date) => format.dateTime(value, { dateStyle: "medium", timeStyle: "short" });

  return (
    <div className="grid gap-5">
      <AutoRefresh active={active !== null} />
      {active ? (
        <Card>
          <CardHeader>
            <div className="space-y-0.5">
              <CardTitle>{t("activeTitle")}</CardTitle>
              <CardDescription>
                <span className="inline-flex items-center gap-1.5">
                  {active.oldNode}
                  <ArrowRightIcon className="size-3.5" aria-hidden />
                  {active.newNode}
                </span>
              </CardDescription>
            </div>
          </CardHeader>
          <CardContent className="grid gap-4">
            <div className="grid max-w-md gap-1.5">
              <div className="flex items-center justify-between text-sm">
                <Badge tone="info">{t(`status.${active.status}`)}</Badge>
                {active.progress ? (
                  <span className="data text-xs text-fg-muted">
                    {formatBytes(active.progress.done, locale)}
                    {active.progress.total > 0 ? ` / ${formatBytes(active.progress.total, locale)}` : ""}
                    {percent !== null ? ` · ${formatPercent(percent, locale, 0)}` : ""}
                  </span>
                ) : null}
              </div>
              <Progress value={percent ?? 0} warnAt={101} dangerAt={101} aria-label={t("progress")} />
            </div>
            <p className="text-sm text-fg-muted">
              {t("activeDescription", { backups: active.backups, started: date(active.createdAt) })}
            </p>
            <div>
              <ConfirmAction
                action={cancelTransferAction}
                hidden={{ id: server.id }}
                trigger={
                  <Button variant="danger">
                    <XIcon />
                    {t("cancel")}
                  </Button>
                }
                title={t("cancelConfirm")}
                description={t("cancelDescription")}
                confirmLabel={t("cancel")}
                cancelLabel={tc("cancel")}
                destructive
              />
            </div>
          </CardContent>
        </Card>
      ) : blocked ? (
        <Notice tone="warning">{t("blocked")}</Notice>
      ) : !options || options.nodes.length === 0 ? (
        <Notice tone="info">{t("noNodes")}</Notice>
      ) : (
        <>
          <Notice tone="info">{t("notice", { node: server.node.name })}</Notice>
          <TransferForm
            id={server.id}
            nodes={options.nodes.map((node) => ({
              id: node.id,
              name: node.name,
              location: node.location.short,
              maintenance: node.maintenance,
              allocations: node.allocations,
            }))}
          />
        </>
      )}

      {overview.history.length > 0 ? (
        <Card>
          <CardHeader>
            <CardTitle>{t("historyTitle")}</CardTitle>
          </CardHeader>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("columns.route")}</TableHead>
                <TableHead>{t("columns.status")}</TableHead>
                <TableHead>{t("columns.started")}</TableHead>
                <TableHead>{t("columns.finished")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {overview.history.map((transfer) => (
                <TableRow key={transfer.id}>
                  <TableCell>
                    <span className="inline-flex items-center gap-1.5 text-fg">
                      {transfer.oldNode}
                      <ArrowRightIcon className="size-3.5 text-fg-faint" aria-hidden />
                      {transfer.newNode}
                    </span>
                    {transfer.error ? (
                      <span className="mt-0.5 block max-w-md text-xs break-words text-negative">
                        {transfer.error}
                      </span>
                    ) : null}
                    {!transfer.cleanedAt ? (
                      <span className="mt-0.5 block max-w-md text-xs text-warning">
                        {t("cleanupPending")}
                      </span>
                    ) : null}
                  </TableCell>
                  <TableCell>
                    <Badge tone={STATUS_TONE[transfer.status]}>{t(`status.${transfer.status}`)}</Badge>
                  </TableCell>
                  <TableCell className="text-sm text-fg-muted">{date(transfer.createdAt)}</TableCell>
                  <TableCell className="text-sm text-fg-muted">
                    {transfer.finishedAt ? date(transfer.finishedAt) : "–"}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Card>
      ) : null}
    </div>
  );
}
