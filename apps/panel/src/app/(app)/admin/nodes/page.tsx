import type { Metadata } from "next";
import Link from "next/link";
import type { Route } from "next";
import { getLocale, getTranslations } from "next-intl/server";
import { PlusIcon, ServerIcon } from "lucide-react";
import { formatMebibytes, formatPercent, nodeCapacity } from "@gsp/shared";
import { buttonVariants } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { PageHeader } from "@/components/ui/page-header";
import { Progress } from "@/components/ui/progress";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { hasAdminPermission, requireAdminPermission } from "@/server/auth/guards";
import { requestTime } from "@/server/request";
import { listNodes } from "@/server/services/nodes";
import { listLocations } from "@/server/services/locations";
import { DaemonVersionBadge, nodeCompatibility } from "./daemon-version";
import { NodeStateBadge } from "./node-state-badge";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("admin.nodes");
  return { title: t("title") };
}

function UsageCell({
  used,
  total,
  label,
  locale,
}: {
  used: number;
  total: number;
  label: string;
  locale: string;
}) {
  const percent = total > 0 ? (used / total) * 100 : 0;
  return (
    <div className="min-w-32 space-y-1">
      <div className="flex justify-between gap-2 text-xs">
        <span className="text-fg-muted">{label}</span>
        <span className="data text-xs text-fg-faint">{formatPercent(percent, locale, 0)}</span>
      </div>
      <Progress value={percent} aria-label={label} />
    </div>
  );
}

export default async function AdminNodesPage() {
  const current = await requireAdminPermission("nodes.read");
  const [t, locale, nodes, locations] = await Promise.all([
    getTranslations("admin.nodes"),
    getLocale(),
    listNodes(requestTime()),
    listLocations(),
  ]);
  const canManage = hasAdminPermission(current, "nodes.manage");

  return (
    <>
      <PageHeader
        title={t("title")}
        description={t("description")}
        actions={
          canManage && locations.length > 0 ? (
            <Link href="/admin/nodes/new" className={buttonVariants({ variant: "primary" })}>
              <PlusIcon />
              {t("new")}
            </Link>
          ) : null
        }
      />
      <Card>
        {nodes.length === 0 ? (
          <EmptyState
            icon={ServerIcon}
            title={t("empty")}
            description={locations.length === 0 ? t("emptyNoLocation") : t("emptyDescription")}
            action={
              locations.length === 0 && hasAdminPermission(current, "locations.manage") ? (
                <Link href="/admin/locations" className={buttonVariants({ variant: "secondary" })}>
                  {t("toLocations")}
                </Link>
              ) : undefined
            }
          />
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("columns.node")}</TableHead>
                <TableHead>{t("columns.state")}</TableHead>
                <TableHead>{t("columns.usage")}</TableHead>
                <TableHead>{t("columns.allocated")}</TableHead>
                <TableHead className="text-right">{t("columns.servers")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {nodes.map((node) => (
                <TableRow key={node.id}>
                  <TableCell>
                    <Link href={`/admin/nodes/${node.id}` as Route} className="group block">
                      <span className="block font-medium text-fg group-hover:text-accent">{node.name}</span>
                      <span className="data block text-xs text-fg-faint">
                        {node.fqdn} · {node.location}
                      </span>
                    </Link>
                  </TableCell>
                  <TableCell>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <NodeStateBadge state={node.state} maintenance={node.maintenance} />
                      <DaemonVersionBadge compatibility={nodeCompatibility(node.daemonApiVersion)} />
                    </div>
                  </TableCell>
                  <TableCell>
                    {node.usage ? (
                      <div className="flex gap-4">
                        <UsageCell used={node.usage.cpu} total={100} label={t("cpu")} locale={locale} />
                        <UsageCell
                          used={node.usage.memUsed}
                          total={node.usage.memTotal}
                          label={t("ram")}
                          locale={locale}
                        />
                        <UsageCell
                          used={node.usage.diskUsed}
                          total={node.usage.diskTotal}
                          label={t("disk")}
                          locale={locale}
                        />
                      </div>
                    ) : (
                      <span className="text-sm text-fg-faint">{t("noUsage")}</span>
                    )}
                  </TableCell>
                  <TableCell>
                    <div className="grid gap-0.5 text-xs text-fg-muted">
                      <span>
                        {t("ram")}{" "}
                        <span className="data text-xs">
                          {formatMebibytes(node.allocatedMemory, locale, "0")} /{" "}
                          {formatMebibytes(nodeCapacity(node.memory, node.memoryOverallocate), locale)}
                        </span>
                      </span>
                      <span>
                        {t("disk")}{" "}
                        <span className="data text-xs">
                          {formatMebibytes(node.allocatedDisk, locale, "0")} /{" "}
                          {formatMebibytes(nodeCapacity(node.disk, node.diskOverallocate), locale)}
                        </span>
                      </span>
                    </div>
                  </TableCell>
                  <TableCell className="data text-right text-fg-muted">{node.servers}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </Card>
    </>
  );
}
