import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { SCHEDULES_PER_SERVER } from "@gsp/shared";
import { canServer, requireServerAccess } from "@/server/auth/server-access";
import { listSchedules } from "@/server/services/schedules";
import { ScheduleForm } from "../schedule-form";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("servers.schedules");
  return { title: t("new") };
}

export default async function NewSchedulePage({ params }: { params: Promise<{ shortId: string }> }) {
  const { shortId } = await params;
  const access = await requireServerAccess(shortId);
  if (!canServer(access, "schedule.create") || (await listSchedules(access)).length >= SCHEDULES_PER_SERVER) {
    notFound();
  }
  return (
    <ScheduleForm shortId={access.server.shortId} schedule={null} renderedAt={new Date().toISOString()} />
  );
}
