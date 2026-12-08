import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { ChevronRightIcon, Trash2Icon } from "lucide-react";
import { ConfirmAction } from "@/components/form/confirm-action";
import { Button } from "@/components/ui/button";
import { Notice } from "@/components/ui/notice";
import { PageHeader } from "@/components/ui/page-header";
import { requireAdminPermission } from "@/server/auth/guards";
import { databaseHostNodeOptions, getDatabaseHost } from "@/server/services/database-hosts";
import { deleteDatabaseHostAction } from "../actions";
import { DatabaseHostForm } from "../host-form";

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  const { id } = await params;
  const host = await getDatabaseHost(id);
  const t = await getTranslations("admin.databaseHosts");
  return { title: host?.name ?? t("title") };
}

export default async function DatabaseHostPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ created?: string }>;
}) {
  await requireAdminPermission("database-hosts.manage");
  const [{ id }, query, t, tc, nodes] = await Promise.all([
    params,
    searchParams,
    getTranslations("admin.databaseHosts"),
    getTranslations("common"),
    databaseHostNodeOptions(),
  ]);
  const host = await getDatabaseHost(id);
  if (!host) {
    notFound();
  }
  return (
    <>
      <PageHeader
        title={host.name}
        description={
          <span className="data">
            {host.host}:{host.port}
          </span>
        }
        breadcrumbs={
          <>
            <Link href="/admin/database-hosts" className="hover:text-fg">
              {t("title")}
            </Link>
            <ChevronRightIcon className="size-3.5" aria-hidden />
            <span className="text-fg-muted">{host.name}</span>
          </>
        }
        actions={
          host.databases > 0 ? null : (
            <ConfirmAction
              action={deleteDatabaseHostAction}
              hidden={{ id: host.id }}
              destructive
              title={t("deleteTitle")}
              description={t("deleteDescription", { name: host.name })}
              confirmLabel={tc("delete")}
              cancelLabel={tc("cancel")}
              trigger={
                <Button variant="secondary">
                  <Trash2Icon />
                  {tc("delete")}
                </Button>
              }
            />
          )
        }
      />
      <div className="grid gap-5">
        {query.created ? <Notice tone="positive">{t("created")}</Notice> : null}
        {host.databases > 0 ? <Notice tone="info">{t("inUse", { count: host.databases })}</Notice> : null}
        <DatabaseHostForm
          values={{
            id: host.id,
            name: host.name,
            host: host.host,
            port: host.port,
            username: host.username,
            hasPassword: host.hasPassword,
            maxDatabases: host.maxDatabases,
            nodeId: host.node?.id ?? null,
          }}
          nodes={nodes}
        />
      </div>
    </>
  );
}
