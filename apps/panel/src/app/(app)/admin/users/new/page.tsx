import type { Metadata } from "next";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { ChevronRightIcon } from "lucide-react";
import { PageHeader } from "@/components/ui/page-header";
import { requireAdminPermission } from "@/server/auth/guards";
import { listRoles } from "@/server/services/admin-roles";
import { CreateUserForm } from "./create-user-form";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("admin.users");
  return { title: t("new") };
}

export default async function NewUserPage() {
  const current = await requireAdminPermission("users.manage");
  const [t, roles] = await Promise.all([getTranslations("admin.users"), listRoles()]);
  return (
    <>
      <PageHeader
        title={t("new")}
        description={t("newDescription")}
        breadcrumbs={
          <>
            <Link href="/admin/users" className="hover:text-fg">
              {t("title")}
            </Link>
            <ChevronRightIcon className="size-3.5" aria-hidden />
            <span className="text-fg-muted">{t("new")}</span>
          </>
        }
      />
      <CreateUserForm
        roles={roles.map((role) => ({ id: role.id, name: role.name }))}
        canGrantAdmin={current.user.rootAdmin}
      />
    </>
  );
}
