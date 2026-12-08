import type { Metadata } from "next";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { BellIcon, PlusIcon } from "lucide-react";
import { NOTIFICATION_TARGETS_GLOBAL } from "@gsp/shared";
import { NotificationTargetTable } from "@/components/notifications/target-table";
import { buttonVariants } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { PageHeader } from "@/components/ui/page-header";
import { requireAdminPermission } from "@/server/auth/guards";
import { listNotificationTargets } from "@/server/services/notifications";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("admin.notifications");
  return { title: t("title") };
}

export default async function AdminNotificationsPage() {
  await requireAdminPermission("notifications.manage");
  const [t, targets] = await Promise.all([
    getTranslations("admin.notifications"),
    listNotificationTargets({ kind: "global" }),
  ]);
  return (
    <>
      <PageHeader
        title={t("title")}
        description={t("description")}
        actions={
          targets.length < NOTIFICATION_TARGETS_GLOBAL ? (
            <Link href="/admin/notifications/new" className={buttonVariants({ variant: "primary" })}>
              <PlusIcon />
              {t("new")}
            </Link>
          ) : null
        }
      />
      <Card>
        {targets.length === 0 ? (
          <EmptyState icon={BellIcon} title={t("empty")} description={t("emptyDescription")} />
        ) : (
          <NotificationTargetTable targets={targets} href={(id) => `/admin/notifications/${id}`} />
        )}
      </Card>
    </>
  );
}
