import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { ChevronRightIcon, Trash2Icon } from "lucide-react";
import { Notice } from "@/components/ui/notice";
import { PageHeader } from "@/components/ui/page-header";
import { parseRolePermissions } from "@/server/auth/permissions";
import { requireAdminPermission } from "@/server/auth/guards";
import { getRole } from "@/server/services/admin-roles";
import { RoleForm } from "../role-form";
import { DeleteRoleButton } from "./delete-role-button";

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  const { id } = await params;
  const role = await getRole(id);
  const t = await getTranslations("admin.roles");
  return { title: role?.name ?? t("title") };
}

export default async function EditRolePage({ params }: { params: Promise<{ id: string }> }) {
  const current = await requireAdminPermission("roles.manage");
  const { id } = await params;
  const [t, role] = await Promise.all([getTranslations("admin.roles"), getRole(id)]);
  if (!role) {
    notFound();
  }
  const ownRole = !current.user.rootAdmin && current.user.adminRoleId === role.id;
  return (
    <>
      <PageHeader
        title={role.name}
        description={t("usedBy", { count: role._count.users })}
        breadcrumbs={
          <>
            <Link href="/admin/roles" className="hover:text-fg">
              {t("title")}
            </Link>
            <ChevronRightIcon className="size-3.5" aria-hidden />
            <span className="text-fg-muted">{role.name}</span>
          </>
        }
        actions={
          ownRole ? null : <DeleteRoleButton id={role.id} users={role._count.users} icon={<Trash2Icon />} />
        }
      />
      {ownRole ? <Notice tone="warning" title={t("ownRole")} className="mb-5" /> : null}
      <RoleForm
        role={{
          id: role.id,
          name: role.name,
          description: role.description ?? "",
          permissions: parseRolePermissions(role.permissions),
        }}
        grantable={ownRole ? [] : current.adminPermissions}
      />
    </>
  );
}
