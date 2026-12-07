import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { ActivityLog } from "@/components/activity/activity-list";
import { parseActivityGroup } from "@/lib/activity-events";
import { parsePage } from "@/lib/utils";
import { hasAdminPermission } from "@/server/auth/guards";
import { canServer, requireServerAccess } from "@/server/auth/server-access";
import { listActivity } from "@/server/services/activity-log";
import { getSettings } from "@/server/settings";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("activity");
  return { title: t("title") };
}

export default async function ServerActivityPage({
  params,
  searchParams,
}: {
  params: Promise<{ shortId: string }>;
  searchParams: Promise<{ page?: string; group?: string }>;
}) {
  const [{ shortId }, query] = await Promise.all([params, searchParams]);
  const access = await requireServerAccess(shortId);
  if (!canServer(access, "activity.read")) {
    notFound();
  }
  const page = parsePage(query.page);
  const group = parseActivityGroup("server", query.group);
  const [result, defaults] = await Promise.all([
    listActivity(
      {
        view: "server",
        serverId: access.server.id,
        viewerId: access.current.user.id,
        admin: hasAdminPermission(access.current, "activity.read"),
      },
      { page, group },
    ),
    getSettings("serverDefaults"),
  ]);
  return (
    <ActivityLog
      view="server"
      basePath={`/servers/${access.server.shortId}/activity`}
      result={result}
      page={page}
      filters={{ group }}
      retentionDays={defaults.activityRetentionDays}
    />
  );
}
