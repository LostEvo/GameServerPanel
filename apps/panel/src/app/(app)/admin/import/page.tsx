import type { Metadata, Route } from "next";
import Link from "next/link";
import { getFormatter, getTranslations } from "next-intl/server";
import { ImportIcon, ServerIcon } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { Notice } from "@/components/ui/notice";
import { PageHeader } from "@/components/ui/page-header";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { requireAdminPermission } from "@/server/auth/guards";
import { listImportRuns } from "@/server/services/pelican-import";
import { NewImportForm } from "./new-import-form";
import { PANEL_LABELS } from "./panel-label";
import { RUN_STATUS_TONE } from "./status";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("admin.import");
  return { title: t("title") };
}

export default async function AdminImportPage() {
  await requireAdminPermission("import.run");
  const [t, format, runs] = await Promise.all([
    getTranslations("admin.import"),
    getFormatter(),
    listImportRuns(),
  ]);
  return (
    <>
      <PageHeader title={t("title")} description={t("description")} />
      <div className="grid gap-5">
        <Notice tone="info" title={t("steps.title")}>
          <ol className="mt-1 list-decimal space-y-0.5 pl-5">
            <li>{t("steps.read")}</li>
            <li>{t("steps.preview")}</li>
            <li>{t("steps.apply")}</li>
            <li>{t("steps.files")}</li>
            <li>{t("steps.complete")}</li>
          </ol>
        </Notice>
        <NewImportForm />
        <Card>
          <CardHeader>
            <div className="space-y-0.5">
              <CardTitle>{t("other.title")}</CardTitle>
              <CardDescription>{t("other.description")}</CardDescription>
            </div>
          </CardHeader>
          <CardContent>
            <ol className="list-decimal space-y-1 pl-5 text-sm text-fg-muted">
              <li>{t("other.step1")}</li>
              <li>{t("other.step2")}</li>
              <li>{t("other.step3")}</li>
              <li>{t("other.step4")}</li>
            </ol>
          </CardContent>
          <CardFooter>
            <Button variant="secondary" asChild>
              <Link href="/admin/servers/new">
                <ServerIcon />
                {t("other.action")}
              </Link>
            </Button>
          </CardFooter>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>{t("runs")}</CardTitle>
          </CardHeader>
          {runs.length === 0 ? (
            <EmptyState icon={ImportIcon} title={t("empty")} />
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t("source")}</TableHead>
                  <TableHead>{t("status")}</TableHead>
                  <TableHead>{t("servers")}</TableHead>
                  <TableHead>{t("created")}</TableHead>
                  <TableHead>{t("updated")}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {runs.map((run) => (
                  <TableRow key={run.id}>
                    <TableCell>
                      <Link
                        href={`/admin/import/${run.id}` as Route}
                        className="font-medium text-fg hover:text-accent"
                      >
                        {run.sourceUrl}
                      </Link>
                      <span className="ml-2 text-xs text-fg-muted">{PANEL_LABELS[run.panel]}</span>
                    </TableCell>
                    <TableCell>
                      <Badge tone={RUN_STATUS_TONE[run.status]}>{t(`runStatus.${run.status}`)}</Badge>
                    </TableCell>
                    <TableCell className="data text-fg-muted">{run.servers}</TableCell>
                    <TableCell className="text-fg-muted">
                      {format.dateTime(run.createdAt, { dateStyle: "medium", timeStyle: "short" })}
                    </TableCell>
                    <TableCell className="text-fg-muted">
                      {format.dateTime(run.updatedAt, { dateStyle: "medium", timeStyle: "short" })}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </Card>
      </div>
    </>
  );
}
