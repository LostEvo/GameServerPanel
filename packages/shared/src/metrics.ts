/** Ein Messpunkt (Node oder Server). Größen in Byte; netRx/netTx sind Bytes im Intervall des Punktes. */
export interface MetricPoint {
  ts: Date;
  cpu: number;
  memUsed: number;
  memTotal: number;
  diskUsed: number;
  diskTotal: number;
  netRx: number;
  netTx: number;
}

/** Ein Zeitslot einer Darstellung; null, wenn in diesem Slot keine Messung vorliegt (Linie wird unterbrochen). */
export interface MetricSlot {
  ts: number;
  cpu: number | null;
  memUsed: number | null;
  memTotal: number | null;
  diskUsed: number | null;
  diskTotal: number | null;
  /** Bytes pro Sekunde */
  netRx: number | null;
  netTx: number | null;
}

export function bucketStart(ts: number, bucketMs: number): number {
  return Math.floor(ts / bucketMs) * bucketMs;
}

/**
 * Verdichtet Punkte auf Zeitfenster: Mittelwert für CPU, RAM und Disk, Maximum der Gesamtgrößen,
 * Summe des Netzverkehrs (er ist bereits pro Intervall angegeben).
 */
export function aggregateMetrics(points: readonly MetricPoint[], bucketMs: number): MetricPoint[] {
  const buckets = new Map<number, MetricPoint[]>();
  for (const point of points) {
    const key = bucketStart(point.ts.getTime(), bucketMs);
    const list = buckets.get(key);
    if (list) {
      list.push(point);
    } else {
      buckets.set(key, [point]);
    }
  }
  return [...buckets.entries()]
    .sort(([a], [b]) => a - b)
    .map(([key, list]) => {
      const average = (pick: (point: MetricPoint) => number) =>
        list.reduce((sum, point) => sum + pick(point), 0) / list.length;
      const maximum = (pick: (point: MetricPoint) => number) => Math.max(...list.map(pick));
      const total = (pick: (point: MetricPoint) => number) =>
        list.reduce((sum, point) => sum + pick(point), 0);
      return {
        ts: new Date(key),
        cpu: average((point) => point.cpu),
        memUsed: Math.round(average((point) => point.memUsed)),
        memTotal: maximum((point) => point.memTotal),
        diskUsed: Math.round(average((point) => point.diskUsed)),
        diskTotal: maximum((point) => point.diskTotal),
        netRx: total((point) => point.netRx),
        netTx: total((point) => point.netTx),
      };
    });
}

/**
 * Legt Punkte auf ein festes Raster von `from` bis `to` (Schritt `stepMs`). Mehrere Punkte in einem Slot werden
 * gemittelt; leere Slots bleiben null. Netzwerte werden in Bytes pro Sekunde umgerechnet.
 * `pointIntervalMs` ist das Intervall, auf das sich netRx/netTx eines Eingangspunktes beziehen.
 */
export function toTimeline(
  points: readonly MetricPoint[],
  from: number,
  to: number,
  stepMs: number,
  pointIntervalMs: number,
): MetricSlot[] {
  const byStep = new Map(
    aggregateMetrics(
      points.filter((point) => point.ts.getTime() >= from && point.ts.getTime() <= to),
      stepMs,
    ).map((point) => [point.ts.getTime(), point]),
  );
  const counts = new Map<number, number>();
  for (const point of points) {
    const key = bucketStart(point.ts.getTime(), stepMs);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const slots: MetricSlot[] = [];
  for (let ts = bucketStart(from, stepMs); ts <= to; ts += stepMs) {
    const point = byStep.get(ts);
    if (!point) {
      slots.push({
        ts,
        cpu: null,
        memUsed: null,
        memTotal: null,
        diskUsed: null,
        diskTotal: null,
        netRx: null,
        netTx: null,
      });
      continue;
    }
    // Summe des Slots geteilt durch die abgedeckte Messzeit = mittlere Rate.
    const coveredSeconds = ((counts.get(ts) ?? 1) * pointIntervalMs) / 1000;
    slots.push({
      ts,
      cpu: point.cpu,
      memUsed: point.memUsed,
      memTotal: point.memTotal,
      diskUsed: point.diskUsed,
      diskTotal: point.diskTotal,
      netRx: point.netRx / coveredSeconds,
      netTx: point.netTx / coveredSeconds,
    });
  }
  return slots;
}
