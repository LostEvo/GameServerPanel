import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { ChevronRightIcon } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Notice } from "@/components/ui/notice";
import { PageHeader } from "@/components/ui/page-header";
import { requireAdminPermission } from "@/server/auth/guards";
import { getImportRun } from "@/server/services/pelican-import";
import { RUN_STATUS_TONE } from "../status";
import { ImportDashboardView } from "./dashboard";
import { ImportPreviewView } from "./preview";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("admin.import");
  return { title: t("title") };
}

export default async function AdminImportRunPage({ params }: { params: Promise<{ id: string }> }) {
  await requireAdminPermission("import.run");
  const { id } = await params;
  const [t, view] = await Promise.all([getTranslations("admin.import"), getImportRun(id)]);
  if (!view) {
    notFound();
  }
  const status =
    view.kind === "preview" ? "PREVIEW" : view.kind === "dashboard" ? view.dashboard.status : view.status;
  const source =
    view.kind === "preview"
      ? view.preview.sourceUrl
      : view.kind === "dashboard"
        ? view.dashboard.sourceUrl
        : id;
  return (
    <>
      <PageHeader
        title={source}
        breadcrumbs={
          <>
            <Link href="/admin/import" className="hover:text-fg">
              {t("title")}
            </Link>
            <ChevronRightIcon className="size-3.5" aria-hidden />
            <span className="text-fg-muted">{t(`runStatus.${status}`)}</span>
          </>
        }
        actions={<Badge tone={RUN_STATUS_TONE[status]}>{t(`runStatus.${status}`)}</Badge>}
      />
      {view.kind === "preview" ? <ImportPreviewView preview={view.preview} /> : null}
      {view.kind === "dashboard" ? <ImportDashboardView dashboard={view.dashboard} /> : null}
      {view.kind === "broken" ? <Notice tone="negative" title={t("broken")} /> : null}
    </>
  );
}
