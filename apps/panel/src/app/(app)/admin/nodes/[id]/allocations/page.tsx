import type { Metadata } from "next";
import Link from "next/link";
import type { Route } from "next";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { NetworkIcon, SearchIcon } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/input";
import { Pagination } from "@/components/ui/pagination";
import { cn } from "@/lib/utils";
import { hasAdminPermission, requireAdminPermission } from "@/server/auth/guards";
import { listAllocations, type AllocationFilter } from "@/server/services/allocations";
import { getNode } from "@/server/services/nodes";
import { AllocationTable } from "./allocation-table";
import { CreateAllocationsForm } from "./create-allocations-form";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("admin.allocations");
  return { title: t("title") };
}

const FILTERS: AllocationFilter[] = ["all", "free", "assigned"];

export default async function NodeAllocationsPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ q?: string; page?: string; filter?: string }>;
}) {
  const current = await requireAdminPermission("nodes.read");
  const [{ id }, search] = await Promise.all([params, searchParams]);
  const node = await getNode(id);
  if (!node) {
    notFound();
  }
  const query = (search.q ?? "").slice(0, 100);
  const filter = FILTERS.find((entry) => entry === search.filter) ?? "all";
  const page = Math.max(1, Number.parseInt(search.page ?? "1", 10) || 1);
  const [t, result] = await Promise.all([
    getTranslations("admin.allocations"),
    listAllocations(node.id, { query, page, filter }),
  ]);
  const canManage = hasAdminPermission(current, "nodes.manage");
  const basePath = `/admin/nodes/${node.id}/allocations`;

  const filterHref = (value: AllocationFilter) => {
    const next = new URLSearchParams();
    if (query) {
      next.set("q", query);
    }
    if (value !== "all") {
      next.set("filter", value);
    }
    const qs = next.toString();
    return (qs ? `${basePath}?${qs}` : basePath) as Route;
  };

  return (
    <div className="grid gap-5">
      {canManage ? (
        <Card>
          <CardHeader>
            <div className="space-y-0.5">
              <CardTitle>{t("addTitle")}</CardTitle>
              <CardDescription>{t("addDescription")}</CardDescription>
            </div>
          </CardHeader>
          <CardContent>
            <CreateAllocationsForm nodeId={node.id} ips={result.ips} />
          </CardContent>
        </Card>
      ) : null}

      <div className="flex flex-wrap items-center justify-between gap-3">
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
            icon={NetworkIcon}
            title={query || filter !== "all" ? t("emptySearch") : t("empty")}
            description={canManage && !query && filter === "all" ? t("emptyDescription") : undefined}
          />
        ) : (
          <AllocationTable
            key={`${filter}:${query}:${page}`}
            nodeId={node.id}
            canManage={canManage}
            items={result.items.map((item) => ({
              id: item.id,
              ip: item.ip,
              port: item.port,
              ipAlias: item.ipAlias,
              notes: item.notes,
              server: item.server ? { id: item.server.id, name: item.server.name } : null,
            }))}
          />
        )}
        <Pagination
          page={page}
          pageCount={result.pageCount}
          basePath={basePath}
          params={{ ...(query ? { q: query } : {}), ...(filter !== "all" ? { filter } : {}) }}
          labels={{
            previous: t("previous"),
            next: t("next"),
            status: t("pageStatus", { page, count: result.pageCount, total: result.total }),
          }}
        />
      </Card>
    </div>
  );
}
