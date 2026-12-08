import { getFormatter, getLocale, getTranslations } from "next-intl/server";
import { daemonCompatibility, formatBytes, formatDuration } from "@gsp/shared";
import type { Node } from "@gsp/db";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { DescriptionList } from "@/components/ui/description-list";
import { Notice } from "@/components/ui/notice";
import { checkNodeSystem } from "@/server/services/nodes";
import { DaemonVersionBadge } from "../daemon-version";
import { RecheckButton } from "./recheck-button";

/** Fragt den Daemon live ab; wird in Suspense gerendert, damit die Seite nicht auf Zeitüberschreitungen wartet. */
export async function SystemCard({ node }: { node: Node }) {
  const [t, format, locale, check] = await Promise.all([
    getTranslations("admin.nodes.system"),
    getFormatter(),
    getLocale(),
    checkNodeSystem(node),
  ]);
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          {t("title")}
          {check.ok ? (
            <Badge tone="positive">
              {t("reachable", { ms: format.number(check.latencyMs, { maximumFractionDigits: 0 }) })}
            </Badge>
          ) : (
            <Badge tone="negative">{t("unreachable")}</Badge>
          )}
        </CardTitle>
        <RecheckButton label={t("recheck")} />
      </CardHeader>
      <CardContent>
        {check.ok ? (
          <DescriptionList
            items={[
              {
                key: "version",
                label: t("version"),
                value: (
                  <span className="flex flex-wrap items-center gap-2">
                    <span className="data">
                      {t("versionValue", {
                        version: check.info.version || "dev",
                        api: check.info.apiVersion,
                      })}
                    </span>
                    <DaemonVersionBadge compatibility={daemonCompatibility(check.info.apiVersion)} />
                  </span>
                ),
              },
              { key: "os", label: t("os"), value: `${check.info.os} (${check.info.architecture})` },
              { key: "kernel", label: t("kernel"), value: <span className="data">{check.info.kernel}</span> },
              {
                key: "cpu",
                label: t("cpu"),
                value: t("cpuValue", { model: check.info.cpuModel, threads: check.info.cpuThreads }),
              },
              { key: "memory", label: t("memory"), value: formatBytes(check.info.memoryTotal, locale) },
              { key: "disk", label: t("disk"), value: formatBytes(check.info.diskTotal, locale) },
              {
                key: "docker",
                label: "Docker",
                value: check.info.docker.running ? (
                  t("dockerValue", {
                    version: check.info.docker.version,
                    running: check.info.docker.containersRunning,
                    total: check.info.docker.containersTotal,
                  })
                ) : (
                  <Badge tone="negative">{t("dockerDown")}</Badge>
                ),
              },
              {
                key: "uptime",
                label: t("uptime"),
                value: <span className="data">{formatDuration(check.info.uptimeSeconds)}</span>,
              },
            ]}
          />
        ) : (
          <Notice tone="negative" title={t(`errors.${check.kind}`, { status: check.status ?? 0 })}>
            {check.detail ? <span className="data text-xs break-all">{check.detail}</span> : null}
          </Notice>
        )}
      </CardContent>
    </Card>
  );
}
