"use client";

import { useState, type ReactNode } from "react";
import { useLocale, useTranslations } from "next-intl";
import { CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { TableIcon } from "lucide-react";
import { byteTicks, formatBytes, formatPercent, type MetricSlot } from "@gsp/shared";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

export type ChartRange = "1h" | "24h" | "7d";

interface SeriesSpec {
  key: keyof Omit<MetricSlot, "ts">;
  label: string;
  color: string;
}

const AXIS_TICK = { fill: "var(--fg-faint)", fontSize: 11 };

function useTimeFormat(range: ChartRange) {
  const locale = useLocale();
  const short = new Intl.DateTimeFormat(
    locale,
    range === "7d" ? { day: "2-digit", month: "2-digit" } : { hour: "2-digit", minute: "2-digit" },
  );
  const long = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" });
  return { short: (ts: number) => short.format(ts), long: (ts: number) => long.format(ts) };
}

/**
 * Linien zeigen einzelne Werte zwischen Lücken nicht an (ein Pfad aus einem Punkt ist unsichtbar),
 * z. B. direkt nach dem ersten Kontakt mit einer Node. Solche Werte bekommen einen Punkt (8 px).
 */
function isolatedDot(slots: MetricSlot[], key: SeriesSpec["key"], color: string) {
  const hasValue = (index: number) => {
    const value = slots[index]?.[key];
    return value !== null && value !== undefined;
  };
  return function IsolatedDot(props: { cx?: number; cy?: number; index?: number }) {
    const { cx, cy, index = 0 } = props;
    if (
      cx === undefined ||
      cy === undefined ||
      !hasValue(index) ||
      hasValue(index - 1) ||
      hasValue(index + 1)
    ) {
      return <g key={`dot-${key}-${index}`} />;
    }
    return (
      <circle
        key={`dot-${key}-${index}`}
        className="isolated-dot"
        cx={cx}
        cy={cy}
        r={4}
        fill={color}
        stroke="var(--panel)"
        strokeWidth={2}
      />
    );
  };
}

/** Einzelner Graph: eine Größe, eine y-Achse; bei zwei Reihen Legende mit aktuellen Werten. */
function MetricChart({
  title,
  slots,
  series,
  range,
  format,
  ticks,
}: {
  title: string;
  slots: MetricSlot[];
  series: SeriesSpec[];
  range: ChartRange;
  format: (value: number) => string;
  /** Feste, gleichmäßige Achsenwerte ab 0; der letzte Wert ist das Maximum der y-Achse. */
  ticks: number[];
}) {
  const t = useTranslations("charts");
  const time = useTimeFormat(range);
  const [showTable, setShowTable] = useState(false);
  const latest = [...slots].reverse().find((slot) => slot[series[0]?.key ?? "cpu"] !== null);
  const filled = slots.filter((slot) => series.some((spec) => slot[spec.key] !== null));

  let legend: ReactNode = null;
  if (series.length > 1) {
    legend = (
      <ul className="flex flex-wrap gap-x-4 gap-y-1">
        {series.map((spec) => {
          const value = latest?.[spec.key];
          return (
            <li key={spec.key} className="flex items-center gap-1.5 text-xs text-fg-muted">
              <span className="h-0.5 w-3 rounded-full" style={{ backgroundColor: spec.color }} aria-hidden />
              {spec.label}
              {value !== null && value !== undefined ? (
                <span className="data text-xs text-fg">{format(value)}</span>
              ) : null}
            </li>
          );
        })}
      </ul>
    );
  }

  return (
    <Card>
      <CardHeader className="py-3">
        <div className="min-w-0 space-y-1">
          <CardTitle className="flex items-baseline gap-2 text-sm">
            {title}
            {series.length === 1 && latest?.[series[0]?.key ?? "cpu"] !== null && latest ? (
              <span className="data text-fg-muted">{format(latest[series[0]?.key ?? "cpu"] ?? 0)}</span>
            ) : null}
          </CardTitle>
          {legend}
        </div>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-pressed={showTable}
          aria-label={showTable ? t("showChart") : t("showTable")}
          onClick={() => {
            setShowTable((value) => !value);
          }}
        >
          <TableIcon />
        </Button>
      </CardHeader>
      <CardContent className="pt-3">
        {showTable ? (
          <div className="max-h-56 overflow-y-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t("time")}</TableHead>
                  {series.map((spec) => (
                    <TableHead key={spec.key} className="text-right">
                      {spec.label}
                    </TableHead>
                  ))}
                </TableRow>
              </TableHeader>
              <TableBody>
                {[...filled].reverse().map((slot) => (
                  <TableRow key={slot.ts}>
                    <TableCell className="text-fg-muted">{time.long(slot.ts)}</TableCell>
                    {series.map((spec) => {
                      const value = slot[spec.key];
                      return (
                        <TableCell key={spec.key} className="data text-right">
                          {value === null ? "–" : format(value)}
                        </TableCell>
                      );
                    })}
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        ) : (
          <div className="h-44" role="img" aria-label={t("chartLabel", { title })}>
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={slots} margin={{ top: 4, right: 4, bottom: 0, left: 0 }}>
                <CartesianGrid vertical={false} stroke="var(--line)" strokeWidth={1} />
                <XAxis
                  dataKey="ts"
                  type="number"
                  scale="time"
                  domain={["dataMin", "dataMax"]}
                  tickFormatter={time.short}
                  tick={AXIS_TICK}
                  tickLine={false}
                  axisLine={{ stroke: "var(--line)" }}
                  minTickGap={40}
                />
                <YAxis
                  domain={[0, ticks.at(-1) ?? "auto"]}
                  ticks={ticks}
                  interval={0}
                  tickFormatter={format}
                  tick={AXIS_TICK}
                  tickLine={false}
                  axisLine={false}
                  width={72}
                />
                <Tooltip
                  cursor={{ stroke: "var(--line-strong)", strokeWidth: 1 }}
                  isAnimationActive={false}
                  content={({ active, label, payload }) => {
                    if (!active || typeof label !== "number" || payload.length === 0) {
                      return null;
                    }
                    return (
                      <div className="rounded-md border border-line-strong bg-overlay px-3 py-2 shadow-menu">
                        <p className="mb-1 text-xs text-fg-faint">{time.long(label)}</p>
                        {series.map((spec) => {
                          const entry = payload.find((item) => item.dataKey === spec.key);
                          const value = typeof entry?.value === "number" ? entry.value : null;
                          return (
                            <p key={spec.key} className="flex items-center gap-2 text-xs text-fg-muted">
                              <span
                                className="h-0.5 w-3 rounded-full"
                                style={{ backgroundColor: spec.color }}
                                aria-hidden
                              />
                              {spec.label}
                              <span className="data ml-auto pl-3 text-xs text-fg">
                                {value === null ? "–" : format(value)}
                              </span>
                            </p>
                          );
                        })}
                      </div>
                    );
                  }}
                />
                {series.map((spec) => (
                  <Line
                    key={spec.key}
                    dataKey={spec.key}
                    name={spec.label}
                    type="monotone"
                    stroke={spec.color}
                    strokeWidth={2}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    dot={isolatedDot(slots, spec.key, spec.color)}
                    activeDot={{ r: 4, strokeWidth: 2, stroke: "var(--panel)" }}
                    connectNulls={false}
                    isAnimationActive={false}
                  />
                ))}
              </LineChart>
            </ResponsiveContainer>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

/** Vier gleichmäßige Achsenwerte von 0 bis max. */
function linearTicks(max: number): number[] {
  return [0, max / 4, max / 2, (max * 3) / 4, max];
}

/**
 * CPU, RAM, Disk und Netzwerk als vier Graphen mit gemeinsamer Zeitachse.
 * Für Nodes ist cpu die Auslastung aller Kerne (0–100 %). Für Server ist cpu Prozent eines Kerns; cpuMax
 * setzt dann das Maximum der Achse (Limit des Servers, ohne Limit aus den Werten gerundet). capacity gibt
 * feste Obergrenzen für RAM und Disk in Byte vor (0 = ohne Limit, Achse folgt den Werten).
 */
export function MetricCharts({
  slots,
  range,
  cpuMax = 100,
  capacity,
}: {
  slots: MetricSlot[];
  range: ChartRange;
  cpuMax?: number;
  capacity?: { memory: number; disk: number };
}) {
  const t = useTranslations("charts");
  const locale = useLocale();
  const bytes = (value: number) => formatBytes(value, locale);
  const rate = (value: number) => `${formatBytes(value, locale)}/s`;
  const max = (key: keyof Omit<MetricSlot, "ts">) => Math.max(0, ...slots.map((slot) => slot[key] ?? 0));
  // RAM und Disk bis zur Gesamtgröße skalieren, damit die Füllhöhe direkt die Auslastung zeigt.
  const capacityTicks = (total: number, used: number) =>
    total > 0 && total >= used ? [0, total / 2, total] : byteTicks(used);
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <MetricChart
        title={t("cpu")}
        slots={slots}
        range={range}
        series={[{ key: "cpu", label: t("cpu"), color: "var(--chart-1)" }]}
        format={(value) => formatPercent(value, locale, 0)}
        ticks={linearTicks(max("cpu") > cpuMax ? Math.ceil(max("cpu") / 100) * 100 : cpuMax)}
      />
      <MetricChart
        title={t("memory")}
        slots={slots}
        range={range}
        series={[{ key: "memUsed", label: t("memory"), color: "var(--chart-1)" }]}
        format={bytes}
        ticks={capacityTicks(capacity ? capacity.memory : max("memTotal"), max("memUsed"))}
      />
      <MetricChart
        title={t("disk")}
        slots={slots}
        range={range}
        series={[{ key: "diskUsed", label: t("disk"), color: "var(--chart-1)" }]}
        format={bytes}
        ticks={capacityTicks(capacity ? capacity.disk : max("diskTotal"), max("diskUsed"))}
      />
      <MetricChart
        title={t("network")}
        slots={slots}
        range={range}
        series={[
          { key: "netRx", label: t("received"), color: "var(--chart-rx)" },
          { key: "netTx", label: t("sent"), color: "var(--chart-tx)" },
        ]}
        format={rate}
        ticks={byteTicks(Math.max(max("netRx"), max("netTx")))}
      />
    </div>
  );
}
