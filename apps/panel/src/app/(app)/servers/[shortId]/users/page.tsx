import type { Metadata } from "next";
import Link from "next/link";
import type { Route } from "next";
import { notFound } from "next/navigation";
import { getFormatter, getTranslations } from "next-intl/server";
import { PlusIcon, UsersIcon } from "lucide-react";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { canServer, requireServerAccess } from "@/server/auth/server-access";
import { listSubusers, SUBUSERS_PER_SERVER } from "@/server/services/subusers";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("servers.users");
  return { title: t("title") };
}

export default async function ServerUsersPage({ params }: { params: Promise<{ shortId: string }> }) {
  const { shortId } = await params;
  const access = await requireServerAccess(shortId);
  const canRead = canServer(access, "user.read");
  // Sub-User ohne Leserecht sehen nur sich selbst (um den Server verlassen zu können)
  if (!canRead && access.role !== "subuser") {
    notFound();
  }
  const [t, format, all] = await Promise.all([
    getTranslations("servers.users"),
    getFormatter(),
    listSubusers(access.server.id),
  ]);
  const subusers = canRead ? all : all.filter((subuser) => subuser.userId === access.current.user.id);
  const base = `/servers/${access.server.shortId}/users`;
  const canAdd = canServer(access, "user.create") && all.length < SUBUSERS_PER_SERVER;
  const canEdit = canServer(access, "user.update") || canServer(access, "user.delete");
  return (
    <Card>
      <CardHeader>
        <div className="space-y-0.5">
          <CardTitle>{t("title")}</CardTitle>
          <CardDescription>
            {canRead
              ? t("description", { count: all.length, max: SUBUSERS_PER_SERVER })
              : t("descriptionSelf")}
          </CardDescription>
        </div>
        {canAdd ? (
          <Link href={`${base}/new` as Route} className={buttonVariants({ variant: "primary", size: "sm" })}>
            <PlusIcon />
            {t("add")}
          </Link>
        ) : null}
      </CardHeader>
      {subusers.length === 0 ? (
        <EmptyState icon={UsersIcon} title={t("emptyTitle")} description={t("emptyDescription")} />
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t("user")}</TableHead>
              <TableHead className="text-right">{t("permissionCount")}</TableHead>
              <TableHead>{t("added")}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {subusers.map((subuser) => {
              const self = subuser.userId === access.current.user.id;
              return (
                <TableRow key={subuser.id}>
                  <TableCell>
                    <div className="flex flex-col">
                      {canEdit || self ? (
                        <Link
                          href={`${base}/${subuser.id}` as Route}
                          className="font-medium text-fg hover:text-accent"
                        >
                          {subuser.username}
                        </Link>
                      ) : (
                        <span className="font-medium text-fg">{subuser.username}</span>
                      )}
                      <span className="text-xs text-fg-faint">
                        {subuser.email}
                        {self ? ` · ${t("you")}` : ""}
                      </span>
                    </div>
                  </TableCell>
                  <TableCell className="data text-right text-fg-muted">
                    {subuser.permissions.length}
                  </TableCell>
                  <TableCell className="text-fg-muted">
                    {format.dateTime(subuser.createdAt, { dateStyle: "medium" })}
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      )}
    </Card>
  );
}
