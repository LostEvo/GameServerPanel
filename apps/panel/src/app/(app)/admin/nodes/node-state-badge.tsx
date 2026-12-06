import { getTranslations } from "next-intl/server";
import type { NodeState } from "@gsp/shared";
import { Badge } from "@/components/ui/badge";
import { StatusDot } from "@/components/ui/status-dot";

/** Zustand einer Node als Badge mit Punkt; Wartung hat Vorrang in der Anzeige. */
export async function NodeStateBadge({ state, maintenance }: { state: NodeState; maintenance: boolean }) {
  const t = await getTranslations("admin.nodes.states");
  if (maintenance) {
    return (
      <Badge tone="warning">
        <StatusDot tone="warning" />
        {t("maintenance")}
      </Badge>
    );
  }
  const tone = state === "online" ? "positive" : state === "offline" ? "negative" : "neutral";
  return (
    <Badge tone={tone}>
      <StatusDot tone={tone} />
      {t(state)}
    </Badge>
  );
}
