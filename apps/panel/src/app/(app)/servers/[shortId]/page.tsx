import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getLocale, getTranslations } from "next-intl/server";
import { formatAddress, formatMebibytes, POWER_ACTIONS, type PowerAction } from "@gsp/shared";
import { InstallLog } from "@/components/servers/install-log";
import { LiveStatus } from "@/components/servers/live-status";
import { Card, CardHeader, CardTitle } from "@/components/ui/card";
import { DescriptionList } from "@/components/ui/description-list";
import { Notice } from "@/components/ui/notice";
import { POWER_PERMISSIONS } from "@/lib/server-state";
import { canServer, requireServerAccess } from "@/server/auth/server-access";
import { loadServerStateResponse } from "@/server/live-state";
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

export default async function ServerOverviewPage({ params }: { params: Promise<{ shortId: string }> }) {
  const { shortId } = await params;
  const access = await requireServerAccess(shortId);
  const [t, locale, server, state] = await Promise.all([
    getTranslations("servers"),
    getLocale(),
    getServerDetail(access.server.id),
    loadServerStateResponse(access),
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
      <LiveStatus shortId={server.shortId} initial={state} permitted={permitted} />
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
    </div>
  );
}
