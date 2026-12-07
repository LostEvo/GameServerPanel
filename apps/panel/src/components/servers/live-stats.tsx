"use client";

import { useLocale, useTranslations } from "next-intl";
import { ArrowDownIcon, ArrowUpIcon, ClockIcon, CpuIcon, MemoryStickIcon, NetworkIcon } from "lucide-react";
import { formatBytes, formatDuration, formatPercent } from "@gsp/shared";
import { StatTile } from "@/components/ui/stat-tile";
import { STATS_HISTORY_MS, type SocketSnapshot, type StatsPoint } from "@/lib/console-socket";

/**
 * Verlauf der letzten Minute als Linie ohne Achsen. Nur Zierde neben dem Zahlenwert, daher aria-hidden.
 * Die Zeitachse ist fest (eine Minute bis jetzt), die y-Achse reicht von 0 bis max.
 */
function Sparkline({
  points,
  value,
  max,
  now,
}: {
  points: readonly StatsPoint[];
  value: (point: StatsPoint) => number;
  max: number;
  now: number;
}) {
  // Die Breite passt sich der Kachel an (48–120 px); Koordinaten laufen daher in Prozent.
  // Der Endpunkt ist ein HTML-Element, damit er beim Strecken rund bleibt; der Einzug von 5 px
  // hält Linie und Punkt vollständig innerhalb der Fläche.
  const box = "relative h-8 min-w-12 max-w-[120px] flex-1 p-[5px]";
  if (points.length === 0 || max <= 0) {
    return <div className={box} aria-hidden />;
  }
  const x = (ts: number) =>
    Math.max(0, Math.min(100, ((ts - (now - STATS_HISTORY_MS)) / STATS_HISTORY_MS) * 100));
  const y = (v: number) => 100 - (Math.min(Math.max(v, 0), max) / max) * 100;
  const path = points.map((point) => `${x(point.ts).toFixed(2)},${y(value(point)).toFixed(2)}`).join(" ");
  const last = points.at(-1);
  return (
    <div className={box} aria-hidden>
      <div className="relative size-full">
        {points.length > 1 ? (
          <svg
            className="absolute inset-0 size-full overflow-visible"
            viewBox="0 0 100 100"
            preserveAspectRatio="none"
          >
            <polyline
              points={path}
              fill="none"
              stroke="var(--chart-1)"
              strokeWidth={2}
              strokeLinecap="round"
              strokeLinejoin="round"
              vectorEffect="non-scaling-stroke"
            />
          </svg>
        ) : null}
        {last ? (
          <span
            className="absolute size-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-panel bg-(--chart-1)"
            style={{ left: `${x(last.ts)}%`, top: `${y(value(last))}%` }}
          />
        ) : null}
      </div>
    </div>
  );
}

export interface ServerLimits {
  /** MiB, 0 = unbegrenzt */
  memory: number;
  /** MiB, 0 = unbegrenzt */
  disk: number;
  /** Prozent eines Kerns, 0 = unbegrenzt */
  cpu: number;
}

/** CPU, RAM, Netzwerk und Laufzeit live aus der Konsolen-Verbindung. */
export function LiveStats({ snapshot, limits }: { snapshot: SocketSnapshot; limits: ServerLimits }) {
  const t = useTranslations("servers.stats");
  const locale = useLocale();
  const stats = snapshot.stats;
  const history = snapshot.history;
  const now = history.at(-1)?.ts ?? 0;
  const dash = "–";
  const idle =
    snapshot.connection === "open"
      ? t("notRunning")
      : snapshot.connection === "closed"
        ? t("disconnected")
        : t("noConnection");

  const memoryLimit = limits.memory > 0 ? limits.memory * 1024 * 1024 : (stats?.memoryLimitBytes ?? 0);
  const cpuScale =
    limits.cpu > 0 ? limits.cpu : Math.max(100, ...history.map((point) => Math.ceil(point.cpu / 100) * 100));

  return (
    <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4" aria-live="off">
      <StatTile
        icon={CpuIcon}
        label={t("cpu")}
        value={
          <span className="font-mono text-2xl tabular-nums">
            {stats ? formatPercent(stats.cpu, locale, 1) : dash}
          </span>
        }
        sub={
          stats
            ? limits.cpu > 0
              ? t("ofLimit", { limit: formatPercent(limits.cpu, locale, 0) })
              : t("unlimited")
            : idle
        }
        aside={<Sparkline points={history} value={(point) => point.cpu} max={cpuScale} now={now} />}
      />
      <StatTile
        icon={MemoryStickIcon}
        label={t("memory")}
        value={
          <span className="font-mono text-2xl tabular-nums">
            {stats ? formatBytes(stats.memoryBytes, locale) : dash}
          </span>
        }
        sub={
          stats
            ? limits.memory > 0
              ? t("ofLimit", { limit: formatBytes(memoryLimit, locale) })
              : t("unlimited")
            : idle
        }
        aside={
          <Sparkline points={history} value={(point) => point.memoryBytes} max={memoryLimit} now={now} />
        }
      />
      <StatTile
        icon={NetworkIcon}
        label={t("network")}
        value={
          stats && snapshot.rates ? (
            <span className="flex flex-wrap items-baseline gap-x-3 font-mono text-lg tabular-nums">
              <span className="inline-flex items-center gap-1">
                <ArrowDownIcon className="size-4 text-chart-rx" aria-label={t("received")} />
                {formatBytes(snapshot.rates.rx, locale)}/s
              </span>
              <span className="inline-flex items-center gap-1">
                <ArrowUpIcon className="size-4 text-chart-tx" aria-label={t("sent")} />
                {formatBytes(snapshot.rates.tx, locale)}/s
              </span>
            </span>
          ) : (
            <span className="font-mono text-2xl tabular-nums">{dash}</span>
          )
        }
        sub={
          stats
            ? t("totals", {
                received: formatBytes(stats.netRxBytes, locale),
                sent: formatBytes(stats.netTxBytes, locale),
              })
            : idle
        }
      />
      <StatTile
        icon={ClockIcon}
        label={t("uptime")}
        value={
          <span className="font-mono text-2xl tabular-nums">
            {stats ? formatDuration(stats.uptimeSeconds) : dash}
          </span>
        }
        sub={
          snapshot.status
            ? limits.disk > 0
              ? t("diskOf", {
                  used: formatBytes(snapshot.status.diskBytes, locale),
                  limit: formatBytes(limits.disk * 1024 * 1024, locale),
                })
              : t("disk", { used: formatBytes(snapshot.status.diskBytes, locale) })
            : idle
        }
      />
    </div>
  );
}
