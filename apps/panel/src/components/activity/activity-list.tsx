import Link from "next/link";
import type { Route } from "next";
import { getFormatter, getLocale, getTranslations } from "next-intl/server";
import type { LucideIcon } from "lucide-react";
import {
  FileIcon,
  HardDriveIcon,
  HistoryIcon,
  LogInIcon,
  PowerIcon,
  SearchIcon,
  ShieldIcon,
  TerminalIcon,
  UserRoundIcon,
  WrenchIcon,
  XIcon,
} from "lucide-react";
import { formatBytes } from "@gsp/shared";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/input";
import { Pagination } from "@/components/ui/pagination";
import {
  activityGroups,
  activityMessageKey,
  type ActivityEvent,
  type ActivityGroup,
  type ActivityView,
} from "@/lib/activity-events";
import { cn } from "@/lib/utils";
import type { ActivityEntry, ActivityPage } from "@/server/services/activity-log";

const ICONS: [prefix: string, icon: LucideIcon][] = [
  ["auth:", LogInIcon],
  ["account:", UserRoundIcon],
  ["admin:", ShieldIcon],
  ["server:power.", PowerIcon],
  ["server:console.", TerminalIcon],
  ["server:file.", FileIcon],
  ["server:sftp.", HardDriveIcon],
  ["server:", WrenchIcon],
];

function iconFor(event: ActivityEvent): LucideIcon {
  return ICONS.find(([prefix]) => event.startsWith(prefix))?.[1] ?? HistoryIcon;
}

/** Aktive Filter einer Ansicht; leere Werte werden nicht in Links übernommen. */
export interface ActivityFilterState<V extends ActivityView> {
  group: ActivityGroup<V> | null;
  actor?: string;
  server?: string;
  ip?: string;
}

function filterParams<V extends ActivityView>(filters: ActivityFilterState<V>): Record<string, string> {
  const params: Record<string, string> = {};
  if (filters.group) {
    params.group = filters.group;
  }
  if (filters.actor) {
    params.actor = filters.actor;
  }
  if (filters.server) {
    params.server = filters.server;
  }
  if (filters.ip) {
    params.ip = filters.ip;
  }
  return params;
}

function hrefWith(basePath: string, params: Record<string, string>): Route {
  const search = new URLSearchParams(params).toString();
  return search ? `${basePath}?${search}` : basePath;
}

/**
 * Protokoll mit Gruppenfilter und Blättern. Im Admin-Bereich verlinken Nutzer, Server und IP-Adressen auf
 * die passend gefilterte Ansicht; dort gibt es zusätzlich eine Suche nach dem Auslöser.
 */
export async function ActivityLog<V extends ActivityView>({
  view,
  basePath,
  result,
  page,
  filters,
  retentionDays,
}: {
  view: V;
  basePath: string;
  result: ActivityPage;
  page: number;
  filters: ActivityFilterState<V>;
  retentionDays: number;
}) {
  const [t, tc, tSettings, format, locale] = await Promise.all([
    getTranslations("activity"),
    getTranslations("common"),
    getTranslations("admin.settings"),
    getFormatter(),
    getLocale(),
  ]);
  const params = filterParams(filters);
  const isAdmin = view === "admin";
  const showActor = view !== "account";
  const filtered = Object.keys(params).length > 0;

  const groupHref = (group: ActivityGroup<V> | null) => {
    const rest = Object.fromEntries(Object.entries(params).filter(([name]) => name !== "group"));
    return hrefWith(basePath, group ? { ...rest, group } : rest);
  };
  const withoutParam = (key: "actor" | "server" | "ip") =>
    hrefWith(basePath, Object.fromEntries(Object.entries(params).filter(([name]) => name !== key)));
  const adminLink = (key: "actor" | "server" | "ip", value: string) =>
    hrefWith(basePath, { ...params, [key]: value });

  // Schlüssel entstehen aus Ereignisnamen und Daten; unbekannte fallen auf den Rohwert zurück.
  type Key = Parameters<typeof t>[0];
  type SettingsKey = Parameters<typeof tSettings>[0];
  const lookup = (path: string, values?: Record<string, string | number>): string | null =>
    t.has(path as Key) ? t(path as Key, values) : null;

  const message = (entry: ActivityEntry): string => {
    const values = { ...entry.values };
    if (entry.event === "admin:settings.updated" && typeof values.section === "string") {
      const label = `${values.section}.title` as SettingsKey;
      values.section = tSettings.has(label) ? tSettings(label) : values.section;
    }
    return lookup(`events.${activityMessageKey(entry.event)}`, values) ?? entry.event;
  };
  const detailLabel = (key: string) => lookup(`properties.${key}`) ?? key;
  const groupLabel = (group: string | null) =>
    group ? (lookup(`groups.${view}.${group}`) ?? group) : t("groups.all");
  const detailValue = (key: string, value: string) => {
    if (value === "true") {
      return tc("yes");
    }
    if (value === "false") {
      return tc("no");
    }
    if (key === "size" && /^\d+$/.test(value)) {
      return formatBytes(Number(value), locale);
    }
    return value;
  };

  return (
    <div className="grid gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <nav
          aria-label={t("filterLabel")}
          className="inline-flex h-9 max-w-full items-center gap-0.5 overflow-x-auto rounded-md border border-line bg-sunken p-0.5"
        >
          {[null, ...activityGroups(view)].map((group) => (
            <Link
              key={group ?? "all"}
              href={groupHref(group)}
              aria-current={filters.group === group ? "page" : undefined}
              className={cn(
                "inline-flex h-full items-center rounded-[5px] px-3 text-sm font-medium whitespace-nowrap transition",
                filters.group === group ? "bg-surface-hover text-fg" : "text-fg-muted hover:text-fg",
              )}
            >
              {groupLabel(group)}
            </Link>
          ))}
        </nav>
        {isAdmin ? (
          <form className="relative w-full sm:w-72" role="search" action={basePath}>
            {Object.entries(params)
              .filter(([key]) => key !== "actor")
              .map(([key, value]) => (
                <input key={key} type="hidden" name={key} value={value} />
              ))}
            <SearchIcon
              className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-fg-faint"
              aria-hidden
            />
            <Input
              name="actor"
              type="search"
              maxLength={100}
              defaultValue={filters.actor ?? ""}
              placeholder={t("searchActor")}
              aria-label={t("searchActor")}
              className="pl-9"
            />
          </form>
        ) : null}
      </div>
      {isAdmin && (filters.server || filters.ip) ? (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          {filters.server ? (
            <Link
              href={withoutParam("server")}
              className="inline-flex items-center gap-1.5 rounded-sm border border-line-strong bg-surface px-2 py-1 text-fg-muted hover:text-fg"
            >
              {t("filterServer")} <span className="data text-fg">{filters.server}</span>
              <XIcon className="size-3.5" aria-label={t("removeFilter")} />
            </Link>
          ) : null}
          {filters.ip ? (
            <Link
              href={withoutParam("ip")}
              className="inline-flex items-center gap-1.5 rounded-sm border border-line-strong bg-surface px-2 py-1 text-fg-muted hover:text-fg"
            >
              {t("filterIp")} <span className="data text-fg">{filters.ip}</span>
              <XIcon className="size-3.5" aria-label={t("removeFilter")} />
            </Link>
          ) : null}
        </div>
      ) : null}
      <Card>
        {result.items.length === 0 ? (
          <EmptyState
            icon={HistoryIcon}
            title={filtered ? t("emptyFiltered") : t("empty")}
            description={t("retention", { days: retentionDays })}
          />
        ) : (
          <ol className="divide-y divide-line">
            {result.items.map((entry) => {
              const Icon = iconFor(entry.event);
              const actorName = entry.actor ? (entry.actor.displayName ?? entry.actor.username) : null;
              return (
                <li key={entry.id} className="flex gap-3 px-4.5 py-3">
                  <div className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-md border border-line-strong bg-surface text-fg-faint">
                    <Icon className="size-3.5" aria-hidden />
                  </div>
                  <div className="grid min-w-0 flex-1 gap-1">
                    <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                      <p className="min-w-0 text-sm break-words text-fg">{message(entry)}</p>
                      <time
                        dateTime={entry.createdAt.toISOString()}
                        className="data shrink-0 text-xs text-fg-faint"
                      >
                        {format.dateTime(entry.createdAt, { dateStyle: "short", timeStyle: "medium" })}
                      </time>
                    </div>
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-fg-muted">
                      {showActor ? (
                        actorName && entry.actor ? (
                          isAdmin ? (
                            <Link
                              href={adminLink("actor", entry.actor.username)}
                              className="hover:text-accent"
                            >
                              {actorName}
                            </Link>
                          ) : (
                            <span>{actorName}</span>
                          )
                        ) : (
                          <span className="text-fg-faint">{t("system")}</span>
                        )
                      ) : null}
                      {entry.apiKey ? <Badge title={entry.apiKey}>{t("viaApi")}</Badge> : null}
                      {entry.viaDaemon ? (
                        <Badge>{entry.event.startsWith("server:sftp.") ? "SFTP" : t("viaDaemon")}</Badge>
                      ) : null}
                      {isAdmin && entry.server ? (
                        <Link href={adminLink("server", entry.server.shortId)} className="hover:text-accent">
                          {entry.server.name}{" "}
                          <span className="data text-fg-faint">{entry.server.shortId}</span>
                        </Link>
                      ) : null}
                      {entry.ip ? (
                        isAdmin ? (
                          <Link
                            href={adminLink("ip", entry.ip)}
                            className="data text-fg-faint hover:text-accent"
                          >
                            {entry.ip}
                          </Link>
                        ) : (
                          <span className="data text-fg-faint">{entry.ip}</span>
                        )
                      ) : null}
                    </div>
                    {entry.details.length > 0 ? (
                      <details className="group text-xs">
                        <summary className="w-fit cursor-pointer text-fg-faint select-none hover:text-fg-muted">
                          {t("details")}
                        </summary>
                        <dl className="mt-2 grid gap-x-4 gap-y-1.5 rounded-md border border-line bg-sunken p-3 sm:grid-cols-[max-content_minmax(0,1fr)]">
                          {entry.details.map((detail) => (
                            <div key={detail.key} className="contents">
                              <dt className="text-fg-faint">{detailLabel(detail.key)}</dt>
                              <dd className="data break-all whitespace-pre-wrap text-fg-muted">
                                {detailValue(detail.key, detail.value)}
                              </dd>
                            </div>
                          ))}
                        </dl>
                      </details>
                    ) : null}
                  </div>
                </li>
              );
            })}
          </ol>
        )}
        <Pagination
          page={page}
          pageCount={result.pageCount}
          basePath={basePath}
          params={params}
          labels={{
            previous: t("previous"),
            next: t("next"),
            status: t("pageStatus", { page, count: result.pageCount, total: result.total }),
          }}
        />
      </Card>
      {result.items.length > 0 ? (
        <p className="text-xs text-fg-faint">{t("retention", { days: retentionDays })}</p>
      ) : null}
    </div>
  );
}
