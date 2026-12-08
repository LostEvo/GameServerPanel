import { getTranslations } from "next-intl/server";
import { Badge } from "@/components/ui/badge";
import type { ScheduleRow } from "@/server/services/schedules";

/** Zustand eines Zeitplans: läuft gerade, angefordert, letztes Ergebnis oder noch nie gelaufen */
export async function RunStatus({ schedule }: { schedule: ScheduleRow }) {
  const t = await getTranslations("servers.schedules.status");
  if (schedule.processing) {
    return <Badge tone="info">{t("running")}</Badge>;
  }
  if (schedule.runRequested) {
    return <Badge tone="info">{t("requested")}</Badge>;
  }
  switch (schedule.lastRunStatus) {
    case "ok":
      return <Badge tone="positive">{t("ok")}</Badge>;
    case "failed":
      return <Badge tone="negative">{t("failed")}</Badge>;
    case "skipped":
      return <Badge tone="warning">{t("skipped")}</Badge>;
    case null:
      return <Badge>{t("never")}</Badge>;
  }
}
