import type { Metadata } from "next";
import Link from "next/link";
import type { Route } from "next";
import { getFormatter, getTranslations } from "next-intl/server";
import { PlusIcon, SearchIcon, UsersIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/input";
import { PageHeader } from "@/components/ui/page-header";
import { Pagination } from "@/components/ui/pagination";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { initials } from "@/lib/initials";
import { hasAdminPermission, requireAdminPermission } from "@/server/auth/guards";
import { listUsers, type UserFilter } from "@/server/services/admin-users";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("admin.users");
  return { title: t("title") };
}

const FILTERS: UserFilter[] = ["all", "admins", "two_factor", "suspended"];

export default async function AdminUsersPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string; page?: string; filter?: string }>;
}) {
  const current = await requireAdminPermission("users.read");
  const params = await searchParams;
  const query = (params.q ?? "").slice(0, 100);
  const filter = FILTERS.find((entry) => entry === params.filter) ?? "all";
  const page = Math.max(1, Number.parseInt(params.page ?? "1", 10) || 1);
  const [t, format, result] = await Promise.all([
    getTranslations("admin.users"),
    getFormatter(),
    listUsers({ query, page, filter }),
  ]);
  const canManage = hasAdminPermission(current, "users.manage");

  const filterHref = (value: UserFilter) => {
    const search = new URLSearchParams();
    if (query) {
      search.set("q", query);
    }
    if (value !== "all") {
      search.set("filter", value);
    }
    const qs = search.toString();
    return (qs ? `/admin/users?${qs}` : "/admin/users") as Route;
  };

  return (
    <>
      <PageHeader
        title={t("title")}
        description={t("description", { count: result.total })}
        actions={
          canManage ? (
            <Link href="/admin/users/new" className={buttonVariants({ variant: "primary" })}>
              <PlusIcon />
              {t("new")}
            </Link>
          ) : null
        }
      />
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex h-9 items-center gap-0.5 rounded-md border border-line bg-sunken p-0.5">
          {FILTERS.map((value) => (
            <Link
              key={value}
              href={filterHref(value)}
              aria-current={filter === value ? "page" : undefined}
              className={cn(
                "inline-flex h-full items-center rounded-[5px] px-3 text-sm font-medium whitespace-nowrap transition",
                filter === value ? "bg-surface-hover text-fg" : "text-fg-muted hover:text-fg",
              )}
            >
              {t(`filters.${value}`)}
            </Link>
          ))}
        </div>
        <form className="relative w-full sm:w-72" role="search">
          {filter !== "all" ? <input type="hidden" name="filter" value={filter} /> : null}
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
            icon={UsersIcon}
            title={t("empty")}
            description={query ? t("emptySearch") : undefined}
          />
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("columns.user")}</TableHead>
                <TableHead>{t("columns.access")}</TableHead>
                <TableHead>{t("columns.security")}</TableHead>
                <TableHead className="text-right">{t("columns.servers")}</TableHead>
                <TableHead>{t("columns.lastLogin")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {result.items.map((user) => {
                const name = user.displayName ?? user.username;
                return (
                  <TableRow key={user.id}>
                    <TableCell>
                      <Link
                        href={`/admin/users/${user.id}` as Route}
                        className="group flex items-center gap-3"
                      >
                        <Avatar className="size-8">
                          {user.image ? <AvatarImage src={user.image} alt="" /> : null}
                          <AvatarFallback>{initials(name)}</AvatarFallback>
                        </Avatar>
                        <span className="min-w-0">
                          <span className="block truncate font-medium text-fg group-hover:text-accent">
                            {name}
                          </span>
                          <span className="block truncate text-xs text-fg-faint">{user.email}</span>
                        </span>
                      </Link>
                    </TableCell>
                    <TableCell>
                      <div className="flex flex-wrap gap-1">
                        {user.rootAdmin ? <Badge tone="accent">{t("rootAdmin")}</Badge> : null}
                        {user.adminRole ? <Badge tone="info">{user.adminRole.name}</Badge> : null}
                        {!user.rootAdmin && !user.adminRole ? <Badge>{t("member")}</Badge> : null}
                        {user.suspended ? <Badge tone="negative">{t("suspended")}</Badge> : null}
                      </div>
                    </TableCell>
                    <TableCell>
                      <div className="flex flex-wrap gap-1">
                        {user.totpEnabledAt ? <Badge tone="positive">2FA</Badge> : null}
                        {user.accounts.some((account) => account.provider === "discord") ? (
                          <Badge>Discord</Badge>
                        ) : null}
                        {user.emailVerifiedAt ? null : <Badge tone="warning">{t("unverified")}</Badge>}
                      </div>
                    </TableCell>
                    <TableCell className="data text-right text-fg-muted">{user._count.servers}</TableCell>
                    <TableCell className="text-fg-muted">
                      {user.lastLoginAt ? format.relativeTime(user.lastLoginAt) : t("never")}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        )}
        <Pagination
          page={page}
          pageCount={result.pageCount}
          basePath="/admin/users"
          params={{ ...(query ? { q: query } : {}), ...(filter !== "all" ? { filter } : {}) }}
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
