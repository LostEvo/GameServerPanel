import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { ChevronRightIcon, Trash2Icon } from "lucide-react";
import { ConfirmAction } from "@/components/form/confirm-action";
import { NotificationTargetForm } from "@/components/notifications/notification-target-form";
import { TestNotificationButton } from "@/components/notifications/test-button";
import { Button } from "@/components/ui/button";
import { Notice } from "@/components/ui/notice";
import { PageHeader } from "@/components/ui/page-header";
import { requireAdminPermission } from "@/server/auth/guards";
import { getNotificationTarget } from "@/server/services/notifications";
import {
  deleteGlobalNotificationAction,
  saveGlobalNotificationAction,
  testGlobalNotificationAction,
} from "../actions";

const GLOBAL = { kind: "global" } as const;

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  await requireAdminPermission("notifications.manage");
  const { id } = await params;
  const [target, t] = await Promise.all([
    getNotificationTarget(GLOBAL, id),
    getTranslations("admin.notifications"),
  ]);
  return { title: target?.name ?? t("title") };
}

export default async function AdminNotificationPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ created?: string }>;
}) {
  await requireAdminPermission("notifications.manage");
  const [{ id }, query, t, tn, tc] = await Promise.all([
    params,
    searchParams,
    getTranslations("admin.notifications"),
    getTranslations("notifications"),
    getTranslations("common"),
  ]);
  const target = await getNotificationTarget(GLOBAL, id);
  if (!target) {
    notFound();
  }
  return (
    <>
      <PageHeader
        title={target.name}
        description={<span className="data">{target.webhook}</span>}
        breadcrumbs={
          <>
            <Link href="/admin/notifications" className="hover:text-fg">
              {t("title")}
            </Link>
            <ChevronRightIcon className="size-3.5" aria-hidden />
            <span className="text-fg-muted">{target.name}</span>
          </>
        }
        actions={
          <div className="flex flex-wrap gap-2">
            <TestNotificationButton
              action={testGlobalNotificationAction}
              hidden={{ id: target.id }}
              label={tn("test")}
            />
            <ConfirmAction
              action={deleteGlobalNotificationAction}
              hidden={{ id: target.id }}
              destructive
              title={tn("deleteTitle")}
              description={tn("deleteDescription", { name: target.name })}
              confirmLabel={tc("delete")}
              cancelLabel={tc("cancel")}
              trigger={
                <Button variant="secondary">
                  <Trash2Icon />
                  {tc("delete")}
                </Button>
              }
            />
          </div>
        }
      />
      <div className="grid gap-5">
        {query.created ? <Notice tone="positive">{tn("created")}</Notice> : null}
        {target.lastError ? (
          <Notice tone={target.enabled ? "negative" : "warning"}>
            {target.enabled
              ? tn("lastError", { error: target.lastError })
              : tn("disabledAfterError", { error: target.lastError })}
          </Notice>
        ) : null}
        <NotificationTargetForm
          action={saveGlobalNotificationAction}
          scope="global"
          values={{
            id: target.id,
            name: target.name,
            webhook: target.webhook,
            events: target.events,
            locale: target.locale,
            enabled: target.enabled,
          }}
        />
      </div>
    </>
  );
}
