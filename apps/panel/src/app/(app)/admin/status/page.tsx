import type { Metadata } from "next";
import { ClockIcon, DatabaseIcon, LayersIcon, ServerCogIcon } from "lucide-react";
import { getFormatter, getTranslations } from "next-intl/server";
import { formatDuration } from "@gsp/shared";
import { Card, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { DescriptionList } from "@/components/ui/description-list";
import { Notice } from "@/components/ui/notice";
import { PageHeader } from "@/components/ui/page-header";
import { StatTile } from "@/components/ui/stat-tile";
import { StatusDot } from "@/components/ui/status-dot";
import { env } from "@/server/env";
import { requireAdminPermission } from "@/server/auth/guards";
import { getHealthReport, type CheckResult } from "@/server/health";
import { getAllSettings } from "@/server/settings";
import { RefreshButton } from "./refresh-button";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("status");
  return { title: t("title") };
}

export default async function StatusPage() {
  await requireAdminPermission("overview.read");
  const [t, tc, format, report, settings] = await Promise.all([
    getTranslations("status"),
    getTranslations("common"),
    getFormatter(),
    getHealthReport(),
    getAllSettings(),
  ]);
  const config = env();

  function serviceTile(label: string, icon: typeof DatabaseIcon, check: CheckResult) {
    return (
      <StatTile
        label={label}
        icon={icon}
        value={check.ok ? t("reachable") : t("unreachable")}
        sub={
          check.ok && check.latencyMs !== null
            ? t("latency", { ms: format.number(check.latencyMs, { maximumFractionDigits: 1 }) })
            : t("errorDetail", { message: check.error ?? tc("unknown") })
        }
        aside={
          <StatusDot
            tone={check.ok ? "positive" : "negative"}
            label={check.ok ? t("reachable") : t("unreachable")}
          />
        }
      />
    );
  }

  const migrations = report.migrations;
  const mail = settings.mail;

  return (
    <>
      <PageHeader
        title={t("title")}
        description={t("description")}
        actions={<RefreshButton label={t("refresh")} />}
      />

      <Notice
        tone={report.status === "ok" ? "positive" : "negative"}
        title={t(`overall.${report.status}`)}
        className="mb-5"
      />

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {serviceTile(t("database"), DatabaseIcon, report.database)}
        {serviceTile(t("redis"), LayersIcon, report.redis)}
        <StatTile
          label={t("migrations")}
          icon={ServerCogIcon}
          value={migrations ? t("migrationsApplied", { count: migrations.applied }) : t("migrationsUnknown")}
          sub={migrations?.pending ? t("migrationsPending") : (migrations?.latest ?? undefined)}
          aside={
            <StatusDot
              tone={!migrations ? "neutral" : migrations.pending ? "warning" : "positive"}
              label={migrations?.pending ? t("migrationsPending") : t("migrations")}
            />
          }
        />
        <StatTile
          label={t("runtime")}
          icon={ClockIcon}
          value={<span className="font-mono tabular-nums">{formatDuration(report.uptimeSeconds)}</span>}
          sub={`Node.js ${report.nodeVersion}`}
        />
      </div>

      <Card className="mt-5">
        <CardHeader>
          <div className="space-y-0.5">
            <CardTitle>{t("configTitle")}</CardTitle>
            <CardDescription>{t("configDescription")}</CardDescription>
          </div>
        </CardHeader>
        <DescriptionList
          items={[
            {
              key: "version",
              label: t("config.version"),
              value: <span className="data">{report.version}</span>,
            },
            {
              key: "node",
              label: t("config.nodeVersion"),
              value: <span className="data">{report.nodeVersion}</span>,
            },
            {
              key: "env",
              label: t("config.environment"),
              value: <span className="data">{config.NODE_ENV}</span>,
            },
            { key: "url", label: t("config.appUrl"), value: <span className="data">{config.APP_URL}</span> },
            { key: "name", label: t("config.panelName"), value: settings.general.panelName },
            {
              key: "locale",
              label: t("config.defaultLocale"),
              value: tc(`languages.${settings.general.defaultLocale}`),
            },
            {
              key: "registration",
              label: t("config.registration"),
              value: t(`registrationModes.${settings.auth.registrationMode}`),
            },
            {
              key: "mail",
              label: t("config.mail"),
              value: mail.enabled ? t("mailState.enabled", { host: mail.host }) : t("mailState.disabled"),
            },
            {
              key: "migration",
              label: t("config.latestMigration"),
              value: <span className="data">{migrations?.latest ?? "–"}</span>,
            },
            {
              key: "checked",
              label: t("config.checkedAt"),
              value: format.dateTime(report.checkedAt, { dateStyle: "medium", timeStyle: "medium" }),
            },
          ]}
        />
      </Card>
    </>
  );
}
