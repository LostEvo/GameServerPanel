import type { Metadata } from "next";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { ChevronRightIcon, ServerIcon } from "lucide-react";
import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { PageHeader } from "@/components/ui/page-header";
import { requireAdminPermission } from "@/server/auth/guards";
import { eggImages, getServerFormOptions } from "@/server/services/servers";
import { CreateServerForm } from "./create-server-form";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("admin.servers");
  return { title: t("new") };
}

export default async function NewServerPage() {
  await requireAdminPermission("servers.create");
  const [t, options] = await Promise.all([getTranslations("admin.servers"), getServerFormOptions()]);
  const ready = options.nodes.some((node) => node.allocations.length > 0) && options.eggs.length > 0;
  return (
    <>
      <PageHeader
        title={t("new")}
        description={t("newDescription")}
        breadcrumbs={
          <>
            <Link href="/admin/servers" className="hover:text-fg">
              {t("title")}
            </Link>
            <ChevronRightIcon className="size-3.5" aria-hidden />
            <span className="text-fg-muted">{t("new")}</span>
          </>
        }
      />
      {ready ? (
        <CreateServerForm
          nodes={options.nodes.map((node) => ({
            id: node.id,
            name: node.name,
            maintenance: node.maintenance,
            location: node.location.short,
            allocations: node.allocations,
          }))}
          eggs={options.eggs.map((egg) => ({
            id: egg.id,
            name: egg.name,
            nest: egg.nest.name,
            startup: egg.startup,
            images: eggImages(egg.dockerImages),
            variables: egg.variables,
          }))}
        />
      ) : (
        <Card>
          <EmptyState icon={ServerIcon} title={t("empty")} description={t("emptyDescription")} />
        </Card>
      )}
    </>
  );
}
