import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { ActivityLog } from "@/components/activity/activity-list";
import { parseActivityGroup } from "@/lib/activity-events";
import { parsePage } from "@/lib/utils";
import { requireUser } from "@/server/auth/guards";
import { listActivity } from "@/server/services/activity-log";
import { getSettings } from "@/server/settings";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("activity");
  return { title: t("title") };
}

export default async function AccountActivityPage({
  searchParams,
}: {
  searchParams: Promise<{ page?: string; group?: string }>;
}) {
  const [current, query] = await Promise.all([requireUser(), searchParams]);
  const page = parsePage(query.page);
  const group = parseActivityGroup("account", query.group);
  const [result, defaults] = await Promise.all([
    listActivity({ view: "account", userId: current.user.id }, { page, group }),
    getSettings("serverDefaults"),
  ]);
  return (
    <ActivityLog
      view="account"
      basePath="/account/activity"
      result={result}
      page={page}
      filters={{ group }}
      retentionDays={defaults.activityRetentionDays}
    />
  );
}
