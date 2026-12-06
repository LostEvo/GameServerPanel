import type { ReactNode } from "react";
import Link from "next/link";
import type { Route } from "next";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { ChevronRightIcon } from "lucide-react";
import { nodeState } from "@gsp/shared";
import { PageHeader } from "@/components/ui/page-header";
import { TabNav } from "@/components/ui/tab-nav";
import { hasAdminPermission, requireAdminPermission } from "@/server/auth/guards";
import { requestTime } from "@/server/request";
import { getNode } from "@/server/services/nodes";
import { NodeStateBadge } from "../node-state-badge";

export default async function NodeLayout({
  params,
  children,
}: {
  params: Promise<{ id: string }>;
  children: ReactNode;
}) {
  const current = await requireAdminPermission("nodes.read");
  const { id } = await params;
  const [t, node] = await Promise.all([getTranslations("admin.nodes"), getNode(id)]);
  if (!node) {
    notFound();
  }
  const base = `/admin/nodes/${node.id}`;
  const canManage = hasAdminPermission(current, "nodes.manage");
  return (
    <>
      <PageHeader
        title={
          <span className="flex flex-wrap items-center gap-2.5">
            {node.name}
            <NodeStateBadge
              state={nodeState(node.lastSeenAt, requestTime())}
              maintenance={node.maintenance}
            />
          </span>
        }
        description={
          <span className="data text-fg-muted">
            {node.scheme}://{node.fqdn}:{node.daemonPort} · {node.location.short}
          </span>
        }
        breadcrumbs={
          <>
            <Link href="/admin/nodes" className="hover:text-fg">
              {t("title")}
            </Link>
            <ChevronRightIcon className="size-3.5" aria-hidden />
            <span className="text-fg-muted">{node.name}</span>
          </>
        }
      />
      <TabNav
        items={[
          { href: base, label: t("tabs.overview") },
          { href: `${base}/allocations` as Route, label: t("tabs.allocations") },
          ...(canManage
            ? [
                { href: `${base}/configuration` as Route, label: t("tabs.configuration") },
                { href: `${base}/settings` as Route, label: t("tabs.settings") },
              ]
            : []),
        ]}
      />
      {children}
    </>
  );
}
