import { getTranslations } from "next-intl/server";
import { DAEMON_API_VERSION, daemonCompatibility, type DaemonCompatibility } from "@gsp/shared";
import { Badge } from "@/components/ui/badge";
import { Notice } from "@/components/ui/notice";

/** Kompatibilität aus der zuletzt gemeldeten API-Version; null, solange die Node sie noch nicht gemeldet hat. */
export function nodeCompatibility(apiVersion: number | null): DaemonCompatibility | null {
  return apiVersion === null ? null : daemonCompatibility(apiVersion);
}

/** Kleines Badge für Listen: nur bei abweichender Version. */
export async function DaemonVersionBadge({ compatibility }: { compatibility: DaemonCompatibility | null }) {
  if (!compatibility || compatibility === "ok") {
    return null;
  }
  const t = await getTranslations("admin.nodes.daemonVersion");
  return <Badge tone="warning">{t(`badge.${compatibility}`)}</Badge>;
}

/** Hinweis mit Anleitung, wenn Daemon und Panel nicht zusammenpassen. */
export async function DaemonVersionNotice({
  apiVersion,
  version,
}: {
  apiVersion: number | null;
  version: string | null;
}) {
  const compatibility = nodeCompatibility(apiVersion);
  if (!compatibility || compatibility === "ok") {
    return null;
  }
  const t = await getTranslations("admin.nodes.daemonVersion");
  return (
    <Notice tone="warning" title={t(`title.${compatibility}`)}>
      {t(`description.${compatibility}`, {
        version: version || "dev",
        api: apiVersion ?? 1,
        expected: DAEMON_API_VERSION,
      })}
    </Notice>
  );
}
