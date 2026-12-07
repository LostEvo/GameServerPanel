import type { Metadata } from "next";
import Link from "next/link";
import type { Route } from "next";
import { getTranslations } from "next-intl/server";
import { PlusIcon, SearchIcon, ServerIcon } from "lucide-react";
import { formatAddress } from "@gsp/shared";
import { ServerStateBadge } from "@/components/servers/server-state-badge";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/input";
import { parsePage } from "@/lib/utils";
import { PageHeader } from "@/components/ui/page-header";
import { Pagination } from "@/components/ui/pagination";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { hasAdminPermission, requireAdminPermission } from "@/server/auth/guards";
import { listServers } from "@/server/services/servers";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("admin.servers");
  return { title: t("title") };
}

export default async function AdminServersPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string; page?: string }>;
}) {
  const current = await requireAdminPermission("servers.read");
  const params = await searchParams;
  const query = (params.q ?? "").slice(0, 100);
  const page = parsePage(params.page);
  const [t, result] = await Promise.all([getTranslations("admin.servers"), listServers({ query, page })]);

  return (
    <>
      <PageHeader
        title={t("title")}
        description={t("description", { count: result.total })}
        actions={
          hasAdminPermission(current, "servers.create") ? (
            <Link href="/admin/servers/new" className={buttonVariants({ variant: "primary" })}>
              <PlusIcon />
              {t("new")}
            </Link>
          ) : null
        }
      />
      <div className="mb-4 flex justify-end">
        <form className="relative w-full sm:w-72" role="search">
          <SearchIcon
            className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-fg-faint"
            aria-hidden
          />
          <Input
            name="q"
            type="search"
            defaultValue={query}
            placeholder={t("search")}
            aria-label={t("search")}
            className="pl-9"
          />
        </form>
      </div>
      <Card>
        {result.items.length === 0 ? (
          <EmptyState
            icon={ServerIcon}
            title={t("empty")}
            description={query ? t("emptySearch") : t("emptyDescription")}
          />
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("columns.server")}</TableHead>
                <TableHead>{t("columns.owner")}</TableHead>
                <TableHead>{t("columns.node")}</TableHead>
                <TableHead>{t("columns.egg")}</TableHead>
                <TableHead>{t("columns.address")}</TableHead>
                <TableHead>{t("columns.status")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {result.items.map((server) => (
                <TableRow key={server.id}>
                  <TableCell>
                    <Link href={`/admin/servers/${server.id}` as Route} className="group block">
                      <span className="block font-medium text-fg group-hover:text-accent">{server.name}</span>
                      <span className="data block text-xs text-fg-faint">{server.shortId}</span>
                    </Link>
                  </TableCell>
                  <TableCell className="text-fg-muted">
                    <Link href={`/admin/users/${server.owner.id}` as Route} className="hover:text-fg">
                      {server.owner.username}
                    </Link>
                  </TableCell>
                  <TableCell className="text-fg-muted">{server.node.name}</TableCell>
                  <TableCell className="text-fg-muted">{server.egg.name}</TableCell>
                  <TableCell className="data text-fg-muted">
                    {formatAddress(server.allocation.ipAlias ?? server.allocation.ip, server.allocation.port)}
                  </TableCell>
                  <TableCell>
                    {server.status ? (
                      <ServerStateBadge state={server.status} />
                    ) : (
                      <Badge tone="positive">{t("installed")}</Badge>
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
        <Pagination
          page={page}
          pageCount={result.pageCount}
          basePath="/admin/servers"
          params={query ? { q: query } : {}}
          labels={{
            previous: t("previous"),
            next: t("next"),
            status: t("pageStatus", { page, count: result.pageCount }),
          }}
        />
      </Card>
    </>
  );
}
