import type { ReactNode } from "react";
import Link from "next/link";
import type { Route } from "next";
import { getTranslations } from "next-intl/server";
import { ChevronRightIcon } from "lucide-react";
import { TabNav } from "@/components/ui/tab-nav";
import { PageHeader } from "@/components/ui/page-header";
import { canServer, requireServerAccess } from "@/server/auth/server-access";

export default async function ServerLayout({
  params,
  children,
}: {
  params: Promise<{ shortId: string }>;
  children: ReactNode;
}) {
  const { shortId } = await params;
  const access = await requireServerAccess(shortId);
  const t = await getTranslations("servers");
  const base: Route = `/servers/${access.server.shortId}`;
  return (
    <>
      <PageHeader
        title={access.server.name}
        description={<span className="data text-fg-muted">{access.server.shortId}</span>}
        breadcrumbs={
          <>
            <Link href="/servers" className="hover:text-fg">
              {t("title")}
            </Link>
            <ChevronRightIcon className="size-3.5" aria-hidden />
            <span className="text-fg-muted">{access.server.name}</span>
          </>
        }
      />
      <TabNav
        items={[
          { href: base, label: t("tabs.overview") },
          ...(canServer(access, "file.read")
            ? [{ href: `${base}/files` as Route, label: t("tabs.files"), prefix: true }]
            : []),
          ...(canServer(access, "logs.read")
            ? [{ href: `${base}/logs` as Route, label: t("tabs.logs") }]
            : []),
          ...(canServer(access, "backup.read")
            ? [{ href: `${base}/backups` as Route, label: t("tabs.backups") }]
            : []),
          ...(canServer(access, "database.read")
            ? [{ href: `${base}/databases` as Route, label: t("tabs.databases") }]
            : []),
          ...(canServer(access, "schedule.read")
            ? [{ href: `${base}/schedules` as Route, label: t("tabs.schedules"), prefix: true }]
            : []),
          ...(canServer(access, "github.read")
            ? [{ href: `${base}/github` as Route, label: t("tabs.github") }]
            : []),
          ...(canServer(access, "notification.read")
            ? [{ href: `${base}/notifications` as Route, label: t("tabs.notifications"), prefix: true }]
            : []),
          ...(canServer(access, "startup.read")
            ? [{ href: `${base}/startup` as Route, label: t("tabs.startup") }]
            : []),
          ...(canServer(access, "user.read") || access.role === "subuser"
            ? [{ href: `${base}/users` as Route, label: t("tabs.users"), prefix: true }]
            : []),
          ...(canServer(access, "activity.read")
            ? [{ href: `${base}/activity` as Route, label: t("tabs.activity") }]
            : []),
          ...(canServer(access, "settings.reinstall")
            ? [{ href: `${base}/manage` as Route, label: t("tabs.manage") }]
            : []),
        ]}
      />
      {children}
    </>
  );
}
