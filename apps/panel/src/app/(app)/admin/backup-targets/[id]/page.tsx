import type { Metadata } from "next";
import Link from "next/link";
import type { Route } from "next";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { ChevronRightIcon, LinkIcon, Trash2Icon } from "lucide-react";
import { isOAuthTargetType } from "@gsp/shared";
import { ConfirmAction } from "@/components/form/confirm-action";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Notice } from "@/components/ui/notice";
import { PageHeader } from "@/components/ui/page-header";
import { requireAdminPermission } from "@/server/auth/guards";
import { backupOAuthRedirectUri } from "@/server/services/backup-oauth";
import { getBackupTarget } from "@/server/services/backup-targets";
import { deleteBackupTargetAction } from "../actions";
import { BackupTargetForm } from "../target-form";

const OAUTH_ERRORS = [
  "state",
  "denied",
  "token_exchange",
  "no_refresh_token",
  "account",
  "not_found",
] as const;

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  const { id } = await params;
  const target = await getBackupTarget(id);
  const t = await getTranslations("admin.backupTargets");
  return { title: target?.name ?? t("title") };
}

export default async function BackupTargetPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ created?: string; connected?: string; oauthError?: string }>;
}) {
  await requireAdminPermission("backup-targets.manage");
  const [{ id }, query, t, tc] = await Promise.all([
    params,
    searchParams,
    getTranslations("admin.backupTargets"),
    getTranslations("common"),
  ]);
  const target = await getBackupTarget(id);
  if (!target) {
    notFound();
  }
  const oauthType = isOAuthTargetType(target.type) ? target.type : null;
  const oauth = oauthType !== null;
  const oauthError = OAUTH_ERRORS.find((error) => error === query.oauthError);
  return (
    <>
      <PageHeader
        title={target.name}
        description={t(`types.${target.type}`)}
        breadcrumbs={
          <>
            <Link href="/admin/backup-targets" className="hover:text-fg">
              {t("title")}
            </Link>
            <ChevronRightIcon className="size-3.5" aria-hidden />
            <span className="text-fg-muted">{target.name}</span>
          </>
        }
        actions={
          target.isDefault || target.backups > 0 ? null : (
            <ConfirmAction
              action={deleteBackupTargetAction}
              hidden={{ id: target.id }}
              destructive
              title={t("deleteTitle")}
              description={t("deleteDescription", { name: target.name })}
              confirmLabel={tc("delete")}
              cancelLabel={tc("cancel")}
              trigger={
                <Button variant="secondary">
                  <Trash2Icon />
                  {tc("delete")}
                </Button>
              }
            />
          )
        }
      />
      <div className="grid gap-5">
        {query.created && !oauth ? <Notice tone="positive">{t("created")}</Notice> : null}
        {query.connected ? (
          <Notice tone="positive">{t("connected", { account: target.account ?? "" })}</Notice>
        ) : null}
        {oauthError ? (
          <Notice tone="negative" title={t("oauthFailed")}>
            {t(`oauthErrors.${oauthError}`)}
          </Notice>
        ) : null}
        {!target.readable ? <Notice tone="negative">{t("unreadable")}</Notice> : null}
        {oauthType ? (
          <Card>
            <CardHeader>
              <div className="space-y-0.5">
                <CardTitle>{t("connection")}</CardTitle>
                <CardDescription>
                  {target.account === ""
                    ? t("notConnected")
                    : t("connectedAs", { account: target.account || t("unknownAccount") })}
                </CardDescription>
              </div>
            </CardHeader>
            <CardContent>
              <a
                href={`/admin/backup-targets/${target.id}/connect` as Route}
                className={buttonVariants({ variant: target.account === "" ? "primary" : "secondary" })}
              >
                <LinkIcon />
                {target.account === "" ? t(`connect.${oauthType}`) : t("reconnect")}
              </a>
            </CardContent>
          </Card>
        ) : null}
        <BackupTargetForm
          values={{
            id: target.id,
            name: target.name,
            type: target.type,
            isDefault: target.isDefault,
            retentionCount: target.retentionCount,
            retentionDays: target.retentionDays,
            fields: target.fields,
            secrets: target.secrets,
          }}
          redirectUri={backupOAuthRedirectUri()}
        />
      </div>
    </>
  );
}
