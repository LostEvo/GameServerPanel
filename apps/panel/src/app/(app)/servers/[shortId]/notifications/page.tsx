import type { Metadata } from "next";
import Link from "next/link";
import type { Route } from "next";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { BellIcon, PlusIcon } from "lucide-react";
import { NOTIFICATION_TARGETS_PER_SERVER } from "@gsp/shared";
import { NotificationTargetTable } from "@/components/notifications/target-table";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { canServer, requireServerAccess } from "@/server/auth/server-access";
import { listNotificationTargets } from "@/server/services/notifications";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("servers.notifications");
  return { title: t("title") };
}

export default async function ServerNotificationsPage({ params }: { params: Promise<{ shortId: string }> }) {
  const { shortId } = await params;
  const access = await requireServerAccess(shortId);
  if (!canServer(access, "notification.read")) {
    notFound();
  }
  const [t, targets] = await Promise.all([
    getTranslations("servers.notifications"),
    listNotificationTargets({ kind: "server", serverId: access.server.id }),
  ]);
  const base = `/servers/${access.server.shortId}/notifications`;
  const canCreate =
    canServer(access, "notification.create") && targets.length < NOTIFICATION_TARGETS_PER_SERVER;
  const canUpdate = canServer(access, "notification.update");
  return (
    <Card>
      <CardHeader>
        <div className="space-y-0.5">
          <CardTitle>{t("title")}</CardTitle>
          <CardDescription>
            {t("description", { count: targets.length, max: NOTIFICATION_TARGETS_PER_SERVER })}
          </CardDescription>
        </div>
        {canCreate ? (
          <Link href={`${base}/new` as Route} className={buttonVariants({ variant: "primary" })}>
            <PlusIcon />
            {t("new")}
          </Link>
        ) : null}
      </CardHeader>
      {targets.length === 0 ? (
        <EmptyState icon={BellIcon} title={t("emptyTitle")} description={t("emptyDescription")} />
      ) : (
        <NotificationTargetTable targets={targets} href={(id) => (canUpdate ? `${base}/${id}` : null)} />
      )}
    </Card>
  );
}
