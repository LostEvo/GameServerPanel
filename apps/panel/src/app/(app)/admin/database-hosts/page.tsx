import type { Metadata } from "next";
import Link from "next/link";
import type { Route } from "next";
import { getTranslations } from "next-intl/server";
import { DatabaseIcon, PlusIcon } from "lucide-react";
import { buttonVariants } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { PageHeader } from "@/components/ui/page-header";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { requireAdminPermission } from "@/server/auth/guards";
import { listDatabaseHosts } from "@/server/services/database-hosts";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("admin.databaseHosts");
  return { title: t("title") };
}

export default async function DatabaseHostsPage() {
  await requireAdminPermission("database-hosts.manage");
  const [t, hosts] = await Promise.all([getTranslations("admin.databaseHosts"), listDatabaseHosts()]);
  return (
    <>
      <PageHeader
        title={t("title")}
        description={t("description")}
        actions={
          <Link href="/admin/database-hosts/new" className={buttonVariants({ variant: "primary" })}>
            <PlusIcon />
            {t("new")}
          </Link>
        }
      />
      <Card>
        {hosts.length === 0 ? (
          <EmptyState icon={DatabaseIcon} title={t("empty")} description={t("emptyDescription")} />
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("columns.host")}</TableHead>
                <TableHead>{t("columns.node")}</TableHead>
                <TableHead className="text-right">{t("columns.databases")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {hosts.map((host) => (
                <TableRow key={host.id}>
                  <TableCell>
                    <Link href={`/admin/database-hosts/${host.id}` as Route} className="group block">
                      <span className="font-medium text-fg group-hover:text-accent">{host.name}</span>
                      <span className="data block text-xs text-fg-faint">
                        {host.username}@{host.host}:{host.port}
                      </span>
                    </Link>
                  </TableCell>
                  <TableCell className="text-sm text-fg-muted">{host.node?.name ?? t("allNodes")}</TableCell>
                  <TableCell className="data text-right text-fg-muted">
                    {host.maxDatabases === null ? host.databases : `${host.databases} / ${host.maxDatabases}`}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </Card>
    </>
  );
}
