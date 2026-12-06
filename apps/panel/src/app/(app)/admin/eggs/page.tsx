import type { Metadata } from "next";
import Link from "next/link";
import type { Route } from "next";
import { getTranslations } from "next-intl/server";
import { EggIcon, FilePlusIcon, FolderPlusIcon, UploadIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { Notice } from "@/components/ui/notice";
import { PageHeader } from "@/components/ui/page-header";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { hasAdminPermission, requireAdminPermission } from "@/server/auth/guards";
import { listNestsWithEggs } from "@/server/services/eggs";
import { CreateEggDialog } from "./create-egg-dialog";
import { ImportEggDialog } from "./import-dialog";
import { NestActions } from "./nest-actions";
import { NestDialog } from "./nest-dialog";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("admin.eggs");
  return { title: t("title") };
}

export default async function AdminEggsPage({
  searchParams,
}: {
  searchParams: Promise<{ deleted?: string }>;
}) {
  const current = await requireAdminPermission("eggs.read");
  const [{ deleted }, t, tn, nests] = await Promise.all([
    searchParams,
    getTranslations("admin.eggs"),
    getTranslations("admin.nests"),
    listNestsWithEggs(),
  ]);
  const canManage = hasAdminPermission(current, "eggs.manage");
  const nestOptions = nests.map((nest) => ({ id: nest.id, name: nest.name }));
  const defaultAuthor = current.user.email;

  const actions = canManage ? (
    <>
      <NestDialog
        nest={null}
        defaultAuthor={defaultAuthor}
        trigger={
          <Button>
            <FolderPlusIcon />
            {tn("new")}
          </Button>
        }
      />
      {nests.length > 0 ? (
        <>
          <CreateEggDialog
            nests={nestOptions}
            defaultAuthor={defaultAuthor}
            trigger={
              <Button>
                <FilePlusIcon />
                {t("new")}
              </Button>
            }
          />
          <ImportEggDialog
            nests={nestOptions}
            target={null}
            trigger={
              <Button variant="primary">
                <UploadIcon />
                {t("import.open")}
              </Button>
            }
          />
        </>
      ) : null}
    </>
  ) : null;

  return (
    <>
      <PageHeader title={t("title")} description={t("description")} actions={actions} />
      {deleted ? (
        <Notice tone="positive" className="mb-5">
          {t("deleted")}
        </Notice>
      ) : null}
      {nests.length === 0 ? (
        <Card>
          <EmptyState icon={EggIcon} title={tn("empty")} description={tn("emptyDescription")} />
        </Card>
      ) : (
        <div className="grid gap-5">
          {nests.map((nest) => (
            <Card key={nest.id}>
              <CardHeader>
                <div className="min-w-0 space-y-0.5">
                  <CardTitle>{nest.name}</CardTitle>
                  <CardDescription>{nest.description ?? tn("noDescription")}</CardDescription>
                </div>
                {canManage ? (
                  <NestActions
                    nest={{
                      id: nest.id,
                      name: nest.name,
                      author: nest.author,
                      description: nest.description ?? "",
                    }}
                    eggs={nest.eggs.length}
                  />
                ) : null}
              </CardHeader>
              {nest.eggs.length === 0 ? (
                <p className="px-4.5 py-4 text-sm text-fg-faint">{tn("noEggs")}</p>
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>{t("columns.name")}</TableHead>
                      <TableHead className="hidden md:table-cell">{t("columns.description")}</TableHead>
                      <TableHead className="text-right">{t("columns.variables")}</TableHead>
                      <TableHead className="text-right">{t("columns.servers")}</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {nest.eggs.map((egg) => (
                      <TableRow key={egg.id}>
                        <TableCell>
                          <Link
                            href={`/admin/eggs/${egg.id}` as Route}
                            className="font-medium text-fg hover:text-accent"
                          >
                            {egg.name}
                          </Link>
                        </TableCell>
                        <TableCell className="hidden max-w-md truncate text-fg-muted md:table-cell">
                          {egg.description ?? "–"}
                        </TableCell>
                        <TableCell className="data text-right text-fg-muted">
                          {egg._count.variables}
                        </TableCell>
                        <TableCell className="data text-right text-fg-muted">{egg._count.servers}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </Card>
          ))}
        </div>
      )}
    </>
  );
}
