import type { Metadata, Route } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ActivityIcon } from "lucide-react";
import { getLocale, getTranslations } from "next-intl/server";
import { formatAddress, formatMebibytes, POWER_ACTIONS, type PowerAction } from "@gsp/shared";
import { InstallLog } from "@/components/servers/install-log";
import { MetricCharts } from "@/components/charts/metric-charts";
import { ServerLive } from "@/components/servers/server-live";
import { Card, CardHeader, CardTitle } from "@/components/ui/card";
import { DescriptionList } from "@/components/ui/description-list";
import { EmptyState } from "@/components/ui/empty-state";
import { Notice } from "@/components/ui/notice";
import { POWER_PERMISSIONS } from "@/lib/server-state";
import { cn } from "@/lib/utils";
import { canServer, requireServerAccess } from "@/server/auth/server-access";
import { loadServerStateResponse } from "@/server/live-state";
import { requestTime } from "@/server/request";
import { loadServerSeries } from "@/server/services/console";
import { METRIC_RANGES, type MetricRange } from "@/server/services/nodes";
import { getServerDetail } from "@/server/services/servers";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ shortId: string }>;
}): Promise<Metadata> {
  const { shortId } = await params;
  const access = await requireServerAccess(shortId);
  return { title: access.server.name };
}

export default async function ServerOverviewPage({
  params,
  searchParams,
}: {
  params: Promise<{ shortId: string }>;
  searchParams: Promise<{ range?: string }>;
}) {
  const [{ shortId }, { range: rangeParam }] = await Promise.all([params, searchParams]);
  const range: MetricRange = METRIC_RANGES.find((entry) => entry === rangeParam) ?? "1h";
  const access = await requireServerAccess(shortId);
  const [t, locale, server, state, slots] = await Promise.all([
    getTranslations("servers"),
    getLocale(),
    getServerDetail(access.server.id),
    loadServerStateResponse(access),
    loadServerSeries(access.server.id, range, requestTime()),
  ]);
  if (!server || !state) {
    notFound();
  }
  const permitted = Object.fromEntries(
    POWER_ACTIONS.map((action) => [action, canServer(access, POWER_PERMISSIONS[action])]),
  ) as Record<PowerAction, boolean>;
  const unlimited = t("overview.unlimited");
  const showInstallLog =
    canServer(access, "control.console.read") &&
    (server.status === "installing" ||
      server.status === "install_failed" ||
      server.status === "reinstall_failed");

  return (
    <div className="grid gap-5">
      {server.status === "installing" ? <Notice tone="info">{t("overview.installing")}</Notice> : null}
      {server.status === "install_failed" || server.status === "reinstall_failed" ? (
        <Notice tone="negative">{t("overview.installFailed")}</Notice>
      ) : null}
      {server.status === "suspended" ? <Notice tone="warning">{t("overview.suspended")}</Notice> : null}
      {server.status === "importing" ? <Notice tone="info">{t("overview.importing")}</Notice> : null}
      {server.status === "transferring" ? <Notice tone="info">{t("overview.transferring")}</Notice> : null}
      <ServerLive
        shortId={server.shortId}
        initial={state}
        permitted={permitted}
        limits={{ memory: server.memory, disk: server.disk, cpu: server.cpu }}
        canReadConsole={canServer(access, "control.console.read")}
        canWriteConsole={canServer(access, "control.console.write")}
      />
      {showInstallLog ? <InstallLog shortId={server.shortId} /> : null}
      <div className="grid gap-5 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>{t("overview.details")}</CardTitle>
          </CardHeader>
          <DescriptionList
            items={[
              {
                key: "address",
                label: t("address"),
                value: (
                  <span className="data">
                    {formatAddress(server.allocation.ipAlias ?? server.allocation.ip, server.allocation.port)}
                  </span>
                ),
              },
              { key: "egg", label: t("egg"), value: server.egg.name },
              { key: "node", label: t("node"), value: `${server.node.name} · ${server.node.location.short}` },
              ...(canServer(access, "allocation.read") && server.allocations.length > 1
                ? [
                    {
                      key: "allocations",
                      label: t("overview.allocations"),
                      value: (
                        <ul className="data grid gap-0.5">
                          {server.allocations.map((allocation) => (
                            <li key={allocation.id}>
                              {formatAddress(allocation.ipAlias ?? allocation.ip, allocation.port)}
                              {allocation.id === server.allocationId ? (
                                <span className="ml-2 font-sans text-xs text-fg-faint">
                                  {t("overview.primary")}
                                </span>
                              ) : null}
                            </li>
                          ))}
                        </ul>
                      ),
                    },
                  ]
                : []),
            ]}
          />
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>{t("overview.limits")}</CardTitle>
          </CardHeader>
          <DescriptionList
            items={[
              {
                key: "memory",
                label: t("overview.memory"),
                value: formatMebibytes(server.memory, locale, unlimited),
              },
              {
                key: "disk",
                label: t("overview.disk"),
                value: formatMebibytes(server.disk, locale, unlimited),
              },
              {
                key: "cpu",
                label: t("overview.cpu"),
                value:
                  server.cpu === 0
                    ? unlimited
                    : t("overview.cpuValue", {
                        percent: server.cpu,
                        cores: Math.round((server.cpu / 100) * 10) / 10,
                      }),
              },
            ]}
          />
        </Card>
      </div>

      <section className="grid gap-3" aria-labelledby="server-history">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 id="server-history" className="text-md text-fg">
            {t("history.title")}
          </h2>
          <nav
            className="inline-flex h-8 items-center gap-0.5 rounded-md border border-line bg-sunken p-0.5"
            aria-label={t("history.range")}
          >
            {METRIC_RANGES.map((entry) => (
              <Link
                key={entry}
                href={`/servers/${server.shortId}?range=${entry}` as Route}
                scroll={false}
                aria-current={entry === range ? "page" : undefined}
                className={cn(
                  "inline-flex h-full items-center rounded-[5px] px-2.5 text-xs font-medium transition",
                  entry === range ? "bg-surface-hover text-fg" : "text-fg-muted hover:text-fg",
                )}
              >
                {t(`history.ranges.${entry}`)}
              </Link>
            ))}
          </nav>
        </div>
        {slots.some((slot) => slot.cpu !== null) ? (
          <MetricCharts
            slots={slots}
            range={range}
            cpuMax={server.cpu > 0 ? server.cpu : 100}
            capacity={{ memory: server.memory * 1024 * 1024, disk: server.disk * 1024 * 1024 }}
          />
        ) : (
          <Card>
            <EmptyState
              icon={ActivityIcon}
              title={t("history.noData")}
              description={t("history.noDataDescription")}
            />
          </Card>
        )}
      </section>
    </div>
  );
}
