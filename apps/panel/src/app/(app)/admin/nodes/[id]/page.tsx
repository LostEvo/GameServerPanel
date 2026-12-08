import { Suspense } from "react";
import type { Metadata } from "next";
import Link from "next/link";
import type { Route } from "next";
import { notFound } from "next/navigation";
import { getFormatter, getLocale, getTranslations } from "next-intl/server";
import { ActivityIcon, CpuIcon, HardDriveIcon, MemoryStickIcon } from "lucide-react";
import { formatBytes, formatMebibytes, formatPercent, nodeCapacity, nodeState } from "@gsp/shared";
import { MetricCharts } from "@/components/charts/metric-charts";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { Progress } from "@/components/ui/progress";
import { Skeleton } from "@/components/ui/skeleton";
import { StatTile } from "@/components/ui/stat-tile";
import { cn } from "@/lib/utils";
import { requestTime } from "@/server/request";
import { requireAdminPermission } from "@/server/auth/guards";
import {
  METRIC_RANGES,
  getNode,
  getNodeCapacityUse,
  getNodeUsage,
  loadNodeSeries,
  type MetricRange,
} from "@/server/services/nodes";
import { DaemonVersionNotice } from "../daemon-version";
import { SystemCard } from "./system-card";

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  const { id } = await params;
  const node = await getNode(id);
  return { title: node?.name };
}

function CapacityRow({
  label,
  used,
  capacity,
  locale,
}: {
  label: string;
  used: number;
  capacity: number;
  locale: string;
}) {
  const percent = capacity > 0 ? (used / capacity) * 100 : 0;
  return (
    <div className="space-y-1.5">
      <div className="flex justify-between gap-3 text-sm">
        <span className="text-fg-muted">{label}</span>
        <span className="data text-fg">
          {formatMebibytes(used, locale, "0")} / {formatMebibytes(capacity, locale)}
        </span>
      </div>
      <Progress value={percent} aria-label={label} />
    </div>
  );
}

export default async function NodeOverviewPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ range?: string }>;
}) {
  await requireAdminPermission("nodes.read");
  const [{ id }, { range: rangeParam }] = await Promise.all([params, searchParams]);
  const range: MetricRange = METRIC_RANGES.find((entry) => entry === rangeParam) ?? "1h";
  const now = requestTime();
  const node = await getNode(id);
  if (!node) {
    notFound();
  }
  const [t, format, locale, usage, allocated, slots] = await Promise.all([
    getTranslations("admin.nodes"),
    getFormatter(),
    getLocale(),
    getNodeUsage(node.id, now),
    getNodeCapacityUse(node.id),
    loadNodeSeries(node.id, range, now),
  ]);
  const state = nodeState(node.lastSeenAt, now);
  const hasData = slots.some((slot) => slot.cpu !== null);

  return (
    <div className="grid gap-5">
      <DaemonVersionNotice apiVersion={node.daemonApiVersion} version={node.daemonVersion} />
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatTile
          label={t("overview.state")}
          icon={ActivityIcon}
          value={t(`states.${node.maintenance ? "maintenance" : state}`)}
          sub={
            node.lastSeenAt
              ? t("overview.lastSeen", { time: format.relativeTime(node.lastSeenAt, now) })
              : t("overview.neverSeen")
          }
        />
        <StatTile
          label={t("cpu")}
          icon={CpuIcon}
          value={usage ? formatPercent(usage.cpu, locale) : "–"}
          sub={usage ? t("overview.measuredAt", { time: format.relativeTime(usage.ts, now) }) : t("noUsage")}
        />
        <StatTile
          label={t("ram")}
          icon={MemoryStickIcon}
          value={usage ? formatBytes(usage.memUsed, locale) : "–"}
          sub={usage ? t("overview.of", { total: formatBytes(usage.memTotal, locale) }) : t("noUsage")}
        />
        <StatTile
          label={t("disk")}
          icon={HardDriveIcon}
          value={usage ? formatBytes(usage.diskUsed, locale) : "–"}
          sub={usage ? t("overview.of", { total: formatBytes(usage.diskTotal, locale) }) : t("noUsage")}
        />
      </div>

      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_340px]">
        <Suspense
          fallback={
            <Card>
              <CardHeader>
                <CardTitle>{t("system.title")}</CardTitle>
              </CardHeader>
              <CardContent className="grid gap-3">
                <Skeleton className="h-4 w-2/3" />
                <Skeleton className="h-4 w-1/2" />
                <Skeleton className="h-4 w-3/5" />
              </CardContent>
            </Card>
          }
        >
          <SystemCard node={node} />
        </Suspense>
        <Card>
          <CardHeader>
            <CardTitle>{t("overview.capacity")}</CardTitle>
          </CardHeader>
          <CardContent className="grid gap-4">
            <CapacityRow
              label={t("ram")}
              used={allocated.memory}
              capacity={nodeCapacity(node.memory, node.memoryOverallocate)}
              locale={locale}
            />
            <CapacityRow
              label={t("disk")}
              used={allocated.disk}
              capacity={nodeCapacity(node.disk, node.diskOverallocate)}
              locale={locale}
            />
            <p className="text-xs text-fg-faint">
              {t("overview.capacityHint", {
                servers: node._count.servers,
                allocations: node._count.allocations,
              })}
            </p>
          </CardContent>
        </Card>
      </div>

      <section className="grid gap-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-md text-fg">{t("overview.history")}</h2>
          <nav
            className="inline-flex h-8 items-center gap-0.5 rounded-md border border-line bg-sunken p-0.5"
            aria-label={t("overview.range")}
          >
            {METRIC_RANGES.map((entry) => (
              <Link
                key={entry}
                href={`/admin/nodes/${node.id}?range=${entry}` as Route}
                scroll={false}
                aria-current={entry === range ? "page" : undefined}
                className={cn(
                  "inline-flex h-full items-center rounded-[5px] px-2.5 text-xs font-medium transition",
                  entry === range ? "bg-surface-hover text-fg" : "text-fg-muted hover:text-fg",
                )}
              >
                {t(`overview.ranges.${entry}`)}
              </Link>
            ))}
          </nav>
        </div>
        {hasData ? (
          <MetricCharts slots={slots} range={range} />
        ) : (
          <Card>
            <EmptyState
              icon={ActivityIcon}
              title={t("overview.noData")}
              description={t("overview.noDataDescription")}
            />
          </Card>
        )}
      </section>
    </div>
  );
}
