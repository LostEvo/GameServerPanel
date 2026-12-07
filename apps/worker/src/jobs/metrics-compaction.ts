import type { DatabaseClient } from "@gsp/db";
import { aggregateMetrics, bucketStart, type MetricPoint } from "@gsp/shared";

const MINUTE_MS = 60_000;
export const QUARTER_MS = 15 * MINUTE_MS;
/** Minutenwerte bleiben 24 h, 15-Minuten-Mittel 7 Tage. */
export const MINUTE_RETENTION_MS = 24 * 60 * MINUTE_MS;
export const QUARTER_RETENTION_MS = 7 * 24 * 60 * MINUTE_MS;

export interface CompactionResult {
  quartersWritten: number;
  minutesDeleted: number;
  quartersDeleted: number;
}

/**
 * Verdichtet Node-Minutenwerte, die älter als 24 h sind, zu 15-Minuten-Mitteln und löscht danach die Rohwerte.
 * Nur vollständig abgelaufene Viertelstunden werden verdichtet, damit kein Fenster in zwei Teilen entsteht.
 */
export async function compactNodeMetrics(
  db: DatabaseClient,
  now: Date = new Date(),
): Promise<CompactionResult> {
  const cutoff = new Date(bucketStart(now.getTime() - MINUTE_RETENTION_MS, QUARTER_MS));
  const rows = await db.nodeMetric.findMany({
    where: { resolution: "MINUTE", ts: { lt: cutoff } },
    orderBy: { ts: "asc" },
  });

  const byNode = new Map<string, MetricPoint[]>();
  for (const row of rows) {
    const point: MetricPoint = {
      ts: row.ts,
      cpu: row.cpu,
      memUsed: Number(row.memUsed),
      memTotal: Number(row.memTotal),
      diskUsed: Number(row.diskUsed),
      diskTotal: Number(row.diskTotal),
      netRx: Number(row.netRx),
      netTx: Number(row.netTx),
    };
    const list = byNode.get(row.nodeId);
    if (list) {
      list.push(point);
    } else {
      byNode.set(row.nodeId, [point]);
    }
  }

  const quarters = [...byNode.entries()].flatMap(([nodeId, points]) =>
    aggregateMetrics(points, QUARTER_MS).map((point) => ({
      nodeId,
      ts: point.ts,
      resolution: "QUARTER" as const,
      cpu: point.cpu,
      memUsed: BigInt(point.memUsed),
      memTotal: BigInt(point.memTotal),
      diskUsed: BigInt(point.diskUsed),
      diskTotal: BigInt(point.diskTotal),
      netRx: BigInt(point.netRx),
      netTx: BigInt(point.netTx),
    })),
  );

  const [written, minutes, oldQuarters] = await db.$transaction([
    db.nodeMetric.createMany({ data: quarters, skipDuplicates: true }),
    db.nodeMetric.deleteMany({ where: { resolution: "MINUTE", ts: { lt: cutoff } } }),
    db.nodeMetric.deleteMany({
      where: {
        resolution: { in: ["QUARTER", "RAW"] },
        ts: { lt: new Date(now.getTime() - QUARTER_RETENTION_MS) },
      },
    }),
  ]);
  return {
    quartersWritten: written.count,
    minutesDeleted: minutes.count,
    quartersDeleted: oldQuarters.count,
  };
}

/** Verdichtet die Minutenwerte der Server wie compactNodeMetrics (Mittel bzw. Summen je Viertelstunde). */
export async function compactServerMetrics(
  db: DatabaseClient,
  now: Date = new Date(),
): Promise<CompactionResult> {
  const cutoff = new Date(bucketStart(now.getTime() - MINUTE_RETENTION_MS, QUARTER_MS));
  const rows = await db.serverMetric.findMany({
    where: { resolution: "MINUTE", ts: { lt: cutoff } },
    orderBy: { ts: "asc" },
  });

  const byServer = new Map<string, MetricPoint[]>();
  for (const row of rows) {
    const point: MetricPoint = {
      ts: row.ts,
      cpu: row.cpu,
      memUsed: Number(row.memUsed),
      memTotal: 0,
      diskUsed: Number(row.diskUsed),
      diskTotal: 0,
      netRx: Number(row.netRx),
      netTx: Number(row.netTx),
    };
    const list = byServer.get(row.serverId);
    if (list) {
      list.push(point);
    } else {
      byServer.set(row.serverId, [point]);
    }
  }

  const quarters = [...byServer.entries()].flatMap(([serverId, points]) =>
    aggregateMetrics(points, QUARTER_MS).map((point) => ({
      serverId,
      ts: point.ts,
      resolution: "QUARTER" as const,
      cpu: point.cpu,
      memUsed: BigInt(point.memUsed),
      diskUsed: BigInt(point.diskUsed),
      netRx: BigInt(point.netRx),
      netTx: BigInt(point.netTx),
    })),
  );

  const [written, minutes, oldQuarters] = await db.$transaction([
    db.serverMetric.createMany({ data: quarters, skipDuplicates: true }),
    db.serverMetric.deleteMany({ where: { resolution: "MINUTE", ts: { lt: cutoff } } }),
    db.serverMetric.deleteMany({
      where: {
        resolution: { in: ["QUARTER", "RAW"] },
        ts: { lt: new Date(now.getTime() - QUARTER_RETENTION_MS) },
      },
    }),
  ]);
  return {
    quartersWritten: written.count,
    minutesDeleted: minutes.count,
    quartersDeleted: oldQuarters.count,
  };
}
