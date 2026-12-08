import type { Metadata } from "next";
import Link from "next/link";
import type { Route } from "next";
import { getFormatter, getTranslations } from "next-intl/server";
import { ServerIcon } from "lucide-react";
import type { NodeDaemonUpdateState } from "@gsp/shared/server";
import { AutoRefresh } from "@/components/ui/auto-refresh";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { CodeBlock } from "@/components/ui/code-block";
import { DescriptionList } from "@/components/ui/description-list";
import { EmptyState } from "@/components/ui/empty-state";
import { Notice } from "@/components/ui/notice";
import { PageHeader } from "@/components/ui/page-header";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { requireAdminPermission } from "@/server/auth/guards";
import { getUpdateOverview } from "@/server/services/updates";
import {
  AutoUpdateSwitch,
  NodeUpdateButton,
  PanelUpdateButtons,
  UpdateAllNodesButton,
} from "./update-controls";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("admin.updates");
  return { title: t("title") };
}

const NODE_TONES: Record<NodeDaemonUpdateState, "neutral" | "positive" | "warning" | "negative" | "info"> = {
  unknown: "neutral",
  current: "positive",
  unsupported: "warning",
  updating: "info",
  failed: "negative",
  outdated: "warning",
};

export default async function AdminUpdatesPage() {
  await requireAdminPermission("system.update");
  const [t, format, overview] = await Promise.all([
    getTranslations("admin.updates"),
    getFormatter(),
    getUpdateOverview(),
  ]);
  const { info, state, status, queued, log, manifest, nodes } = overview;
  const running = status?.state === "running" && !status.stale;
  const busy = running || queued;
  const nodesUpdating = nodes.some((node) => node.state === "updating");
  const pendingNodes = nodes.filter(
    (node) => (node.state === "outdated" || node.state === "failed") && !node.offline,
  ).length;
  const dateTime = (value: string | Date) =>
    format.dateTime(new Date(value), { dateStyle: "medium", timeStyle: "short" });

  return (
    <>
      <AutoRefresh active={busy || nodesUpdating} />
      <PageHeader title={t("title")} description={t("description")} />

      <div className="grid gap-6">
        <Card>
          <CardHeader className="flex flex-wrap items-start justify-between gap-4">
            <div className="space-y-0.5">
              <CardTitle>{t("panel")}</CardTitle>
              <CardDescription>{t("panelDescription")}</CardDescription>
            </div>
            {info ? (
              <PanelUpdateButtons
                canUpdate={state?.updateAvailable ?? false}
                busy={busy}
                latest={state?.latest ?? null}
              />
            ) : null}
          </CardHeader>
          {info ? (
            <>
              <DescriptionList
                items={[
                  {
                    key: "current",
                    label: t("current"),
                    value: <span className="font-mono">{state?.current ?? "–"}</span>,
                  },
                  {
                    key: "latest",
                    label: t("latest"),
                    value: state ? (
                      <span className="flex flex-wrap items-center gap-2">
                        <span className="font-mono">{state.latest}</span>
                        {state.updateAvailable ? (
                          <Badge tone="accent">
                            {state.mode === "git" && state.behind > 0
                              ? t("behind", { count: state.behind })
                              : t("available")}
                          </Badge>
                        ) : (
                          <Badge tone="positive">{t("upToDate")}</Badge>
                        )}
                      </span>
                    ) : (
                      t("neverChecked")
                    ),
                  },
                  { key: "mode", label: t("mode"), value: t(`modes.${info.mode}`) },
                  {
                    key: "checked",
                    label: t("checkedAt"),
                    value: state ? dateTime(state.checkedAt) : "–",
                  },
                ]}
              />
              <CardContent className="grid gap-4 border-t border-line pt-4">
                {state?.error ? (
                  <Notice tone="negative" title={t("checkFailed")}>
                    {state.error}
                  </Notice>
                ) : null}
                {queued && !running ? <Notice title={t("queued")}>{t("queuedDescription")}</Notice> : null}
                {status ? <UpdateStatusNotice status={status} t={t} dateTime={dateTime} /> : null}
                {state && state.commits.length > 0 ? (
                  <div className="grid gap-2">
                    <h3 className="text-2xs font-semibold tracking-[0.06em] text-fg-faint uppercase">
                      {t("changes")}
                    </h3>
                    <ul className="grid gap-1 text-sm">
                      {state.commits.map((commit) => (
                        <li key={commit.sha} className="flex gap-3">
                          <span className="shrink-0 font-mono text-xs text-fg-faint">
                            {commit.sha.slice(0, 7)}
                          </span>
                          <span className="min-w-0 break-words">{commit.subject}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : null}
                {log.length > 0 ? (
                  <details className="group" open={running}>
                    <summary className="cursor-pointer text-sm text-fg-muted hover:text-fg">
                      {t("log")}
                    </summary>
                    <pre className="mt-2 max-h-80 overflow-auto rounded-md border border-line bg-bg p-3 font-mono text-xs leading-relaxed text-fg-muted">
                      {log.join("\n")}
                    </pre>
                  </details>
                ) : null}
              </CardContent>
            </>
          ) : (
            <CardContent className="grid gap-3">
              <Notice tone="warning" title={t("notInstalled")}>
                {t("notInstalledDescription")}
              </Notice>
              <CodeBlock code="sudo ./deploy/update.sh install" label={t("installCommand")} />
            </CardContent>
          )}
        </Card>

        <Card>
          <CardHeader className="flex flex-wrap items-start justify-between gap-4">
            <div className="space-y-0.5">
              <CardTitle>{t("nodes")}</CardTitle>
              <CardDescription>
                {manifest ? t("nodesDescription", { version: manifest.version }) : t("noManifest")}
              </CardDescription>
            </div>
            {manifest ? <UpdateAllNodesButton count={pendingNodes} /> : null}
          </CardHeader>
          <CardContent className="border-b border-line pb-4">
            <AutoUpdateSwitch enabled={overview.autoUpdateDaemons} />
          </CardContent>
          {nodes.length === 0 ? (
            <EmptyState icon={ServerIcon} title={t("noNodes")} description={t("noNodesDescription")} />
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t("node")}</TableHead>
                  <TableHead>{t("version")}</TableHead>
                  <TableHead>{t("state")}</TableHead>
                  <TableHead className="text-right">
                    <span className="sr-only">{t("actions")}</span>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {nodes.map((node) => (
                  <TableRow key={node.id}>
                    <TableCell>
                      <Link
                        href={`/admin/nodes/${node.id}` as Route}
                        className="font-medium hover:text-accent"
                      >
                        {node.name}
                      </Link>
                      <p className="text-xs text-fg-faint">{node.fqdn}</p>
                    </TableCell>
                    <TableCell className="font-mono text-xs">{node.daemonVersion ?? "–"}</TableCell>
                    <TableCell>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <Badge tone={NODE_TONES[node.state]}>{t(`nodeStates.${node.state}`)}</Badge>
                        {node.offline ? <Badge tone="negative">{t("offline")}</Badge> : null}
                        {node.maintenance ? <Badge tone="warning">{t("maintenance")}</Badge> : null}
                      </div>
                      {node.error && node.state !== "current" ? (
                        <p className="mt-1 max-w-md text-xs break-words text-negative">{node.error}</p>
                      ) : null}
                      {node.state === "unsupported" ? (
                        <p className="mt-1 max-w-md text-xs text-fg-faint">{t("unsupportedHint")}</p>
                      ) : null}
                    </TableCell>
                    <TableCell className="text-right">
                      {node.state === "outdated" || node.state === "failed" ? (
                        <div className="flex justify-end">
                          <NodeUpdateButton nodeId={node.id} name={node.name} disabled={node.offline} />
                        </div>
                      ) : null}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </Card>
      </div>
    </>
  );
}

function UpdateStatusNotice({
  status,
  t,
  dateTime,
}: {
  status: NonNullable<Awaited<ReturnType<typeof getUpdateOverview>>["status"]>;
  t: Awaited<ReturnType<typeof getTranslations<"admin.updates">>>;
  dateTime: (value: string) => string;
}) {
  if (status.state === "running") {
    return status.stale ? (
      <Notice tone="warning" title={t("stale")}>
        {t("staleDescription", { at: dateTime(status.startedAt) })}
      </Notice>
    ) : (
      <Notice title={t("running")}>{status.message || t("runningDescription")}</Notice>
    );
  }
  if (status.state === "failed") {
    return (
      <Notice tone="negative" title={t("failed")}>
        {status.message}
      </Notice>
    );
  }
  return (
    <Notice tone="positive" title={t("succeeded", { at: dateTime(status.finishedAt ?? status.startedAt) })}>
      {status.message}
    </Notice>
  );
}
