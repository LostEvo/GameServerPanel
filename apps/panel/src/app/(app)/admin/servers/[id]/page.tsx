import type { Metadata } from "next";
import Link from "next/link";
import type { Route } from "next";
import { notFound } from "next/navigation";
import { getFormatter, getTranslations } from "next-intl/server";
import { formatAddress, POWER_ACTIONS, renderStartupPreview, type PowerAction } from "@gsp/shared";
import { InstallLog } from "@/components/servers/install-log";
import { LiveStatus } from "@/components/servers/live-status";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { DescriptionList } from "@/components/ui/description-list";
import { Notice } from "@/components/ui/notice";
import { POWER_PERMISSIONS } from "@/lib/server-state";
import { requireAdminPermission } from "@/server/auth/guards";
import { canServer, resolveServerAccess } from "@/server/auth/server-access";
import { loadServerStateResponse } from "@/server/live-state";
import { effectiveVariables, getServerDetail } from "@/server/services/servers";

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  const { id } = await params;
  const server = await getServerDetail(id);
  return { title: server?.name };
}

export default async function AdminServerOverviewPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ created?: string }>;
}) {
  const current = await requireAdminPermission("servers.read");
  const { id } = await params;
  const { created } = await searchParams;
  const server = await getServerDetail(id);
  if (!server) {
    notFound();
  }
  const access = await resolveServerAccess(current, server.shortId);
  if (!access) {
    notFound();
  }
  const [t, ts, format, state] = await Promise.all([
    getTranslations("admin.servers"),
    getTranslations("servers"),
    getFormatter(),
    loadServerStateResponse(access),
  ]);
  if (!state) {
    notFound();
  }
  const permitted = Object.fromEntries(
    POWER_ACTIONS.map((action) => [action, canServer(access, POWER_PERMISSIONS[action])]),
  ) as Record<PowerAction, boolean>;
  const environment = Object.fromEntries(
    effectiveVariables(server).map((variable) => [variable.envName, variable.value]),
  );
  const installRelated =
    server.status === "installing" ||
    server.status === "install_failed" ||
    server.status === "reinstall_failed";

  return (
    <div className="grid gap-5">
      {created ? <Notice tone="positive">{t("created")}</Notice> : null}
      {server.status === "install_failed" || server.status === "reinstall_failed" ? (
        <Notice tone="negative">{ts("overview.installFailed")}</Notice>
      ) : null}
      <LiveStatus shortId={server.shortId} initial={state} permitted={permitted} />
      {installRelated ? <InstallLog shortId={server.shortId} /> : null}
      <Card>
        <CardHeader>
          <CardTitle>{t("overview.details")}</CardTitle>
        </CardHeader>
        <DescriptionList
          items={[
            { key: "uuid", label: t("overview.uuid"), value: <span className="data">{server.uuid}</span> },
            {
              key: "owner",
              label: t("overview.owner"),
              value: (
                <Link href={`/admin/users/${server.owner.id}` as Route} className="hover:text-accent">
                  {server.owner.username} <span className="text-fg-faint">· {server.owner.email}</span>
                </Link>
              ),
            },
            {
              key: "node",
              label: t("overview.node"),
              value: (
                <Link href={`/admin/nodes/${server.node.id}` as Route} className="hover:text-accent">
                  {server.node.name}
                </Link>
              ),
            },
            {
              key: "egg",
              label: t("overview.egg"),
              value: (
                <Link href={`/admin/eggs/${server.egg.id}` as Route} className="hover:text-accent">
                  {server.egg.name} <span className="text-fg-faint">· {server.egg.nest.name}</span>
                </Link>
              ),
            },
            {
              key: "address",
              label: t("overview.address"),
              value: (
                <ul className="data grid gap-0.5">
                  {server.allocations.map((allocation) => (
                    <li key={allocation.id}>
                      {formatAddress(allocation.ip, allocation.port)}
                      {allocation.ipAlias ? (
                        <span className="text-fg-faint"> ({allocation.ipAlias})</span>
                      ) : null}
                      {allocation.id === server.allocationId ? (
                        <span className="ml-2 font-sans text-xs text-fg-faint">{ts("overview.primary")}</span>
                      ) : null}
                    </li>
                  ))}
                </ul>
              ),
            },
            ...(server.externalId
              ? [
                  {
                    key: "externalId",
                    label: t("overview.externalId"),
                    value: <span className="data">{server.externalId}</span>,
                  },
                ]
              : []),
            {
              key: "createdAt",
              label: t("overview.createdAt"),
              value: format.dateTime(server.createdAt, { dateStyle: "medium", timeStyle: "short" }),
            },
            {
              key: "installedAt",
              label: t("overview.installedAt"),
              value: server.installedAt
                ? format.dateTime(server.installedAt, { dateStyle: "medium", timeStyle: "short" })
                : t("overview.never"),
            },
          ]}
        />
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>{t("overview.startupPreview")}</CardTitle>
        </CardHeader>
        <CardContent>
          <pre className="data overflow-x-auto rounded-md border border-line bg-sunken p-3 text-xs whitespace-pre-wrap text-fg-muted">
            {renderStartupPreview(server.startup, {
              memory: server.memory,
              ip: server.allocation.ip,
              port: server.allocation.port,
              environment,
            })}
          </pre>
        </CardContent>
      </Card>
    </div>
  );
}
