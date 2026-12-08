import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getFormatter, getTranslations } from "next-intl/server";
import { DatabaseIcon } from "lucide-react";
import { databasePrefix } from "@gsp/shared";
import { Card, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { Notice } from "@/components/ui/notice";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { canServer, requireServerAccess } from "@/server/auth/server-access";
import { listDatabases } from "@/server/services/databases";
import { CreateDatabaseDialog } from "./create-database-dialog";
import { DatabaseRowActions } from "./database-row-actions";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("servers.databases");
  return { title: t("title") };
}

export default async function ServerDatabasesPage({ params }: { params: Promise<{ shortId: string }> }) {
  const { shortId } = await params;
  const access = await requireServerAccess(shortId);
  if (!canServer(access, "database.read")) {
    notFound();
  }
  const [t, format, overview] = await Promise.all([
    getTranslations("servers.databases"),
    getFormatter(),
    listDatabases(access),
  ]);
  if (!overview) {
    notFound();
  }
  const permissions = {
    viewPassword: canServer(access, "database.view-password"),
    update: canServer(access, "database.update"),
    delete: canServer(access, "database.delete"),
  };
  const canCreate = canServer(access, "database.create") && overview.limit > 0;
  const used = overview.databases.length;

  return (
    <div className="grid gap-5">
      {canCreate && !overview.hostAvailable && used < overview.limit ? (
        <Notice tone="warning">{t("noHost")}</Notice>
      ) : null}
      <Card>
        <CardHeader>
          <div className="space-y-0.5">
            <CardTitle>{t("title")}</CardTitle>
            <CardDescription>
              {overview.limit === 0 ? t("disabled") : t("description", { used, limit: overview.limit })}
            </CardDescription>
          </div>
          {canCreate ? (
            <CreateDatabaseDialog
              shortId={access.server.shortId}
              prefix={databasePrefix(access.server.shortId)}
              disabled={used >= overview.limit || !overview.hostAvailable}
            />
          ) : null}
        </CardHeader>
        {used === 0 ? (
          <EmptyState icon={DatabaseIcon} title={t("emptyTitle")} description={t("emptyDescription")} />
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("columns.database")}</TableHead>
                <TableHead>{t("columns.username")}</TableHead>
                <TableHead>{t("columns.host")}</TableHead>
                <TableHead>{t("columns.remote")}</TableHead>
                <TableHead className="w-0">
                  <span className="sr-only">{t("columns.actions")}</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {overview.databases.map((database) => (
                <TableRow key={database.id}>
                  <TableCell>
                    <span className="data block text-sm text-fg">{database.database}</span>
                    <span className="block text-xs text-fg-faint">
                      {format.dateTime(database.createdAt, { dateStyle: "medium" })}
                    </span>
                  </TableCell>
                  <TableCell className="data text-sm text-fg-muted">{database.username}</TableCell>
                  <TableCell>
                    <span className="data block text-sm text-fg-muted">
                      {database.host.address}:{database.host.port}
                    </span>
                    <span className="block text-xs text-fg-faint">{database.host.name}</span>
                  </TableCell>
                  <TableCell className="data text-sm text-fg-muted">{database.remote}</TableCell>
                  <TableCell>
                    <DatabaseRowActions
                      shortId={access.server.shortId}
                      database={{
                        id: database.id,
                        database: database.database,
                        username: database.username,
                        address: database.host.address,
                        port: database.host.port,
                      }}
                      permissions={permissions}
                    />
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </Card>
    </div>
  );
}
