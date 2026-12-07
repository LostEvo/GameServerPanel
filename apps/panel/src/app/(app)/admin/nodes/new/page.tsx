import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { ChevronRightIcon } from "lucide-react";
import { PageHeader } from "@/components/ui/page-header";
import { requireAdminPermission } from "@/server/auth/guards";
import { listLocations } from "@/server/services/locations";
import { NodeForm } from "../node-form";
import { NEW_NODE_DEFAULTS } from "../node-form-values";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("admin.nodes");
  return { title: t("new") };
}

export default async function NewNodePage() {
  await requireAdminPermission("nodes.manage");
  const [t, locations] = await Promise.all([getTranslations("admin.nodes"), listLocations()]);
  const first = locations[0];
  if (!first) {
    redirect("/admin/nodes");
  }
  return (
    <>
      <PageHeader
        title={t("new")}
        description={t("newDescription")}
        breadcrumbs={
          <>
            <Link href="/admin/nodes" className="hover:text-fg">
              {t("title")}
            </Link>
            <ChevronRightIcon className="size-3.5" aria-hidden />
            <span className="text-fg-muted">{t("new")}</span>
          </>
        }
      />
      <NodeForm
        values={{ ...NEW_NODE_DEFAULTS, locationId: first.id }}
        locations={locations.map((location) => ({ id: location.id, short: location.short }))}
      />
    </>
  );
}
