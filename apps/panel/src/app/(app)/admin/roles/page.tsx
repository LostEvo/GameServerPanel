import type { Metadata } from "next";
import Link from "next/link";
import type { Route } from "next";
import { getTranslations } from "next-intl/server";
import { PlusIcon, ShieldCheckIcon } from "lucide-react";
import { buttonVariants } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { PageHeader } from "@/components/ui/page-header";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { parseRolePermissions } from "@/server/auth/permissions";
import { requireAdminPermission } from "@/server/auth/guards";
import { listRoles } from "@/server/services/admin-roles";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("admin.roles");
  return { title: t("title") };
}

export default async function AdminRolesPage() {
  await requireAdminPermission("roles.manage");
  const [t, roles] = await Promise.all([getTranslations("admin.roles"), listRoles()]);
  return (
    <>
      <PageHeader
        title={t("title")}
        description={t("description")}
        actions={
          <Link href="/admin/roles/new" className={buttonVariants({ variant: "primary" })}>
            <PlusIcon />
            {t("new")}
          </Link>
        }
      />
      <Card>
        {roles.length === 0 ? (
          <EmptyState icon={ShieldCheckIcon} title={t("empty")} description={t("emptyDescription")} />
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("name")}</TableHead>
                <TableHead className="text-right">{t("permissionCount")}</TableHead>
                <TableHead className="text-right">{t("userCount")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {roles.map((role) => (
                <TableRow key={role.id}>
                  <TableCell>
                    <Link
                      href={`/admin/roles/${role.id}` as Route}
                      className="font-medium text-fg hover:text-accent"
                    >
                      {role.name}
                    </Link>
                    {role.description ? <p className="text-xs text-fg-faint">{role.description}</p> : null}
                  </TableCell>
                  <TableCell className="data text-right text-fg-muted">
                    {parseRolePermissions(role.permissions).length}
                  </TableCell>
                  <TableCell className="data text-right text-fg-muted">{role._count.users}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </Card>
    </>
  );
}
