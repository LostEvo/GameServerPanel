import type { Metadata } from "next";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { ChevronRightIcon } from "lucide-react";
import { DEFAULT_NOTIFICATION_EVENTS } from "@gsp/shared";
import { NotificationTargetForm } from "@/components/notifications/notification-target-form";
import { PageHeader } from "@/components/ui/page-header";
import { requireAdminPermission } from "@/server/auth/guards";
import { getSettings } from "@/server/settings";
import { saveGlobalNotificationAction } from "../actions";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("admin.notifications");
  return { title: t("new") };
}

export default async function NewAdminNotificationPage() {
  await requireAdminPermission("notifications.manage");
  const [t, general] = await Promise.all([getTranslations("admin.notifications"), getSettings("general")]);
  return (
    <>
      <PageHeader
        title={t("new")}
        description={t("newDescription")}
        breadcrumbs={
          <>
            <Link href="/admin/notifications" className="hover:text-fg">
              {t("title")}
            </Link>
            <ChevronRightIcon className="size-3.5" aria-hidden />
            <span className="text-fg-muted">{t("new")}</span>
          </>
        }
      />
      <NotificationTargetForm
        action={saveGlobalNotificationAction}
        scope="global"
        values={{
          id: null,
          name: "",
          webhook: null,
          events: DEFAULT_NOTIFICATION_EVENTS,
          locale: general.defaultLocale,
          enabled: true,
        }}
      />
    </>
  );
}
