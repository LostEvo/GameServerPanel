import type { Metadata } from "next";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { ChevronRightIcon } from "lucide-react";
import { PageHeader } from "@/components/ui/page-header";
import { requireAdminPermission } from "@/server/auth/guards";
import { databaseHostNodeOptions } from "@/server/services/database-hosts";
import { DatabaseHostForm } from "../host-form";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("admin.databaseHosts");
  return { title: t("new") };
}

export default async function NewDatabaseHostPage() {
  await requireAdminPermission("database-hosts.manage");
  const [t, nodes] = await Promise.all([getTranslations("admin.databaseHosts"), databaseHostNodeOptions()]);
  return (
    <>
      <PageHeader
        title={t("new")}
        description={t("newDescription")}
        breadcrumbs={
          <>
            <Link href="/admin/database-hosts" className="hover:text-fg">
              {t("title")}
            </Link>
            <ChevronRightIcon className="size-3.5" aria-hidden />
            <span className="text-fg-muted">{t("new")}</span>
          </>
        }
      />
      <DatabaseHostForm
        values={{
          id: null,
          name: "",
          host: "",
          port: 3306,
          username: "",
          hasPassword: false,
          maxDatabases: null,
          nodeId: null,
        }}
        nodes={nodes}
      />
    </>
  );
}
