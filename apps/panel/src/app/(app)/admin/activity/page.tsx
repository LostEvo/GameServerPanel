import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { ActivityLog } from "@/components/activity/activity-list";
import { PageHeader } from "@/components/ui/page-header";
import { parseActivityGroup } from "@/lib/activity-events";
import { parsePage } from "@/lib/utils";
import { requireAdminPermission } from "@/server/auth/guards";
import { listActivity } from "@/server/services/activity-log";
import { getSettings } from "@/server/settings";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("activity");
  return { title: t("title") };
}

const SHORT_ID = /^[0-9a-f]{8}$/;
/** IPv4 oder IPv6, wie sie im Protokoll stehen */
const IP = /^[0-9a-f.:]{2,45}$/i;

export default async function AdminActivityPage({
  searchParams,
}: {
  searchParams: Promise<{ page?: string; group?: string; actor?: string; server?: string; ip?: string }>;
}) {
  await requireAdminPermission("activity.read");
  const query = await searchParams;
  const page = parsePage(query.page);
  const group = parseActivityGroup("admin", query.group);
  const actor = (query.actor ?? "").trim().slice(0, 100) || undefined;
  const server = query.server && SHORT_ID.test(query.server) ? query.server : undefined;
  const ip = query.ip && IP.test(query.ip) ? query.ip : undefined;
  const [t, result, defaults] = await Promise.all([
    getTranslations("activity"),
    listActivity({ view: "admin" }, { page, group, actor, serverShortId: server, ip }),
    getSettings("serverDefaults"),
  ]);
  return (
    <>
      <PageHeader title={t("title")} description={t("adminDescription", { count: result.total })} />
      <ActivityLog
        view="admin"
        basePath="/admin/activity"
        result={result}
        page={page}
        filters={{ group, actor, server, ip }}
        retentionDays={defaults.activityRetentionDays}
      />
    </>
  );
}
