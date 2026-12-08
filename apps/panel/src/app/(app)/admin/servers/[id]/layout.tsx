import type { ReactNode } from "react";
import Link from "next/link";
import type { Route } from "next";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { ChevronRightIcon, ExternalLinkIcon } from "lucide-react";
import { buttonVariants } from "@/components/ui/button";
import { PageHeader } from "@/components/ui/page-header";
import { TabNav } from "@/components/ui/tab-nav";
import { hasAdminPermission, requireAdminPermission } from "@/server/auth/guards";
import { db } from "@/server/db";

export default async function AdminServerLayout({
  params,
  children,
}: {
  params: Promise<{ id: string }>;
  children: ReactNode;
}) {
  const current = await requireAdminPermission("servers.read");
  const { id } = await params;
  const [t, server] = await Promise.all([
    getTranslations("admin.servers"),
    db().server.findUnique({ where: { id }, select: { id: true, name: true, shortId: true, uuid: true } }),
  ]);
  if (!server) {
    notFound();
  }
  const base: Route = `/admin/servers/${server.id}`;
  return (
    <>
      <PageHeader
        title={server.name}
        description={<span className="data text-fg-muted">{server.uuid}</span>}
        breadcrumbs={
          <>
            <Link href="/admin/servers" className="hover:text-fg">
              {t("title")}
            </Link>
            <ChevronRightIcon className="size-3.5" aria-hidden />
            <span className="text-fg-muted">{server.name}</span>
          </>
        }
        actions={
          <Link
            href={`/servers/${server.shortId}` as Route}
            className={buttonVariants({ variant: "secondary" })}
          >
            <ExternalLinkIcon />
            {t("overview.userView")}
          </Link>
        }
      />
      <TabNav
        items={[
          { href: base, label: t("tabs.overview") },
          ...(hasAdminPermission(current, "servers.manage")
            ? [
                { href: `${base}/details` as Route, label: t("tabs.details") },
                { href: `${base}/build` as Route, label: t("tabs.build") },
                { href: `${base}/startup` as Route, label: t("tabs.startup") },
                { href: `${base}/transfer` as Route, label: t("tabs.transfer") },
                { href: `${base}/manage` as Route, label: t("tabs.manage") },
              ]
            : []),
        ]}
      />
      {children}
    </>
  );
}
