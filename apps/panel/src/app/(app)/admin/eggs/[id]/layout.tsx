import type { ReactNode } from "react";
import Link from "next/link";
import type { Route } from "next";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { ChevronRightIcon } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { PageHeader } from "@/components/ui/page-header";
import { TabNav } from "@/components/ui/tab-nav";
import { requireAdminPermission } from "@/server/auth/guards";
import { getEgg } from "@/server/services/eggs";
import { ExportMenu } from "./export-menu";

export default async function EggLayout({
  params,
  children,
}: {
  params: Promise<{ id: string }>;
  children: ReactNode;
}) {
  await requireAdminPermission("eggs.read");
  const { id } = await params;
  const [t, egg] = await Promise.all([getTranslations("admin.eggs"), getEgg(id)]);
  if (!egg) {
    notFound();
  }
  const base = `/admin/eggs/${egg.id}`;
  return (
    <>
      <PageHeader
        title={
          <span className="flex flex-wrap items-center gap-2.5">
            {egg.name}
            <Badge>{egg.nest.name}</Badge>
          </span>
        }
        description={<span className="data text-fg-faint">{egg.uuid}</span>}
        breadcrumbs={
          <>
            <Link href="/admin/eggs" className="hover:text-fg">
              {t("title")}
            </Link>
            <ChevronRightIcon className="size-3.5" aria-hidden />
            <span className="text-fg-muted">{egg.name}</span>
          </>
        }
        actions={<ExportMenu eggId={egg.id} />}
      />
      <TabNav
        items={[
          { href: base, label: t("tabs.general") },
          { href: `${base}/startup` as Route, label: t("tabs.startup") },
          { href: `${base}/variables` as Route, label: t("tabs.variables") },
          { href: `${base}/install` as Route, label: t("tabs.install") },
          { href: `${base}/config` as Route, label: t("tabs.config") },
        ]}
      />
      {children}
    </>
  );
}
