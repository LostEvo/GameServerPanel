import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getLocale, getTranslations } from "next-intl/server";
import {
  DEFAULT_NOTIFICATION_EVENTS,
  isServerNotificationEvent,
  localeSchema,
  NOTIFICATION_TARGETS_PER_SERVER,
} from "@gsp/shared";
import { NotificationTargetForm } from "@/components/notifications/notification-target-form";
import { canServer, requireServerAccess } from "@/server/auth/server-access";
import { listNotificationTargets } from "@/server/services/notifications";
import { saveServerNotificationAction } from "../actions";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("servers.notifications");
  return { title: t("new") };
}

export default async function NewServerNotificationPage({
  params,
}: {
  params: Promise<{ shortId: string }>;
}) {
  const { shortId } = await params;
  const access = await requireServerAccess(shortId);
  if (
    !canServer(access, "notification.create") ||
    (await listNotificationTargets({ kind: "server", serverId: access.server.id })).length >=
      NOTIFICATION_TARGETS_PER_SERVER
  ) {
    notFound();
  }
  const locale = localeSchema.catch("de").parse(await getLocale());
  return (
    <NotificationTargetForm
      action={saveServerNotificationAction}
      scope="server"
      hidden={{ shortId: access.server.shortId }}
      values={{
        id: null,
        name: "",
        webhook: null,
        events: DEFAULT_NOTIFICATION_EVENTS.filter(isServerNotificationEvent),
        locale,
        enabled: true,
      }}
    />
  );
}
