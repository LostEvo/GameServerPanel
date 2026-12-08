import type { Metadata } from "next";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { ChevronRightIcon } from "lucide-react";
import { PageHeader } from "@/components/ui/page-header";
import { requireAdminPermission } from "@/server/auth/guards";
import { backupOAuthRedirectUri } from "@/server/services/backup-oauth";
import { BackupTargetForm } from "../target-form";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("admin.backupTargets");
  return { title: t("new") };
}

export default async function NewBackupTargetPage() {
  await requireAdminPermission("backup-targets.manage");
  const t = await getTranslations("admin.backupTargets");
  return (
    <>
      <PageHeader
        title={t("new")}
        description={t("newDescription")}
        breadcrumbs={
          <>
            <Link href="/admin/backup-targets" className="hover:text-fg">
              {t("title")}
            </Link>
            <ChevronRightIcon className="size-3.5" aria-hidden />
            <span className="text-fg-muted">{t("new")}</span>
          </>
        }
      />
      <BackupTargetForm
        values={{
          id: null,
          name: "",
          type: "s3",
          isDefault: false,
          retentionCount: null,
          retentionDays: null,
          fields: {},
          secrets: {},
        }}
        redirectUri={backupOAuthRedirectUri()}
      />
    </>
  );
}
