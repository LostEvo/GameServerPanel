import { useTranslations } from "next-intl";
import { Badge } from "@/components/ui/badge";
import { StatusDot } from "@/components/ui/status-dot";
import { isTransitional, stateTone, type DisplayState } from "@/lib/server-state";

/** Zustand eines Servers als Badge mit Punkt; Übergangszustände pulsieren. */
export function ServerStateBadge({ state }: { state: DisplayState }) {
  const t = useTranslations("servers.states");
  const tone = stateTone(state);
  return (
    <Badge tone={tone}>
      <StatusDot tone={tone} pulse={isTransitional(state)} />
      {t(state)}
    </Badge>
  );
}
