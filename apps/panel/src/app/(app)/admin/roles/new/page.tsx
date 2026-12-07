import type { Metadata } from "next";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { ChevronRightIcon } from "lucide-react";
import { PageHeader } from "@/components/ui/page-header";
import { requireAdminPermission } from "@/server/auth/guards";
import { RoleForm } from "../role-form";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("admin.roles");
  return { title: t("new") };
}

export default async function NewRolePage() {
  const current = await requireAdminPermission("roles.manage");
  const t = await getTranslations("admin.roles");
  return (
    <>
      <PageHeader
        title={t("new")}
        breadcrumbs={
          <>
            <Link href="/admin/roles" className="hover:text-fg">
              {t("title")}
            </Link>
            <ChevronRightIcon className="size-3.5" aria-hidden />
            <span className="text-fg-muted">{t("new")}</span>
          </>
        }
      />
      <RoleForm role={null} grantable={current.adminPermissions} />
    </>
  );
}
