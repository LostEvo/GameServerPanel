import type { Metadata } from "next";
import Link from "next/link";
import type { Route } from "next";
import { getTranslations } from "next-intl/server";
import { ArrowRightIcon, ServerIcon } from "lucide-react";
import { formatAddress } from "@gsp/shared";
import { LiveStateBadge } from "@/components/servers/live-state-badge";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { Notice } from "@/components/ui/notice";
import { PageHeader } from "@/components/ui/page-header";
import { listUserServers } from "@/server/auth/server-access";
import { requireUser } from "@/server/auth/guards";
import { db } from "@/server/db";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("servers");
  return { title: t("title") };
}

export default async function ServersPage() {
  const current = await requireUser();
  const [t, servers, nodes] = await Promise.all([
    getTranslations("servers"),
    listUserServers(current.user.id),
    current.user.rootAdmin ? db().node.count() : Promise.resolve(null),
  ]);

  return (
    <>
      <PageHeader title={t("title")} description={t("description")} />
      {nodes === 0 ? (
        <Notice tone="info" title={t("setupTitle")} className="mb-4">
          <p className="mb-2">{t("setupDescription")}</p>
          <Button asChild size="sm">
            <Link href="/setup/node">
              {t("setupAction")}
              <ArrowRightIcon aria-hidden />
            </Link>
          </Button>
        </Notice>
      ) : null}
      {servers.length === 0 ? (
        <Card>
          <EmptyState icon={ServerIcon} title={t("empty")} description={t("emptyDescription")} />
        </Card>
      ) : (
        <ul className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
          {servers.map((server) => (
            <li key={server.id}>
              <Link
                href={`/servers/${server.shortId}` as Route}
                className="group flex h-full flex-col gap-3 rounded-lg border border-line bg-surface p-4 transition hover:border-line-strong hover:bg-surface-hover focus-visible:outline-2 focus-visible:outline-accent"
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <span className="block truncate font-medium text-fg group-hover:text-accent">
                      {server.name}
                    </span>
                    <span className="data block text-xs text-fg-faint">{server.shortId}</span>
                  </div>
                  <LiveStateBadge shortId={server.shortId} fallback={server.status} />
                </div>
                <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
                  <dt className="text-fg-faint">{t("address")}</dt>
                  <dd className="data truncate text-fg-muted">
                    {formatAddress(server.allocation.ipAlias ?? server.allocation.ip, server.allocation.port)}
                  </dd>
                  <dt className="text-fg-faint">{t("egg")}</dt>
                  <dd className="truncate text-fg-muted">{server.egg.name}</dd>
                  <dt className="text-fg-faint">{t("node")}</dt>
                  <dd className="truncate text-fg-muted">{server.node.name}</dd>
                </dl>
                {server.ownerId !== current.user.id ? (
                  <Badge tone="info" className="self-start">
                    {t("shared")}
                  </Badge>
                ) : null}
              </Link>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
