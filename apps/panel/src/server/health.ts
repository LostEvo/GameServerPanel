import "server-only";
import { performance } from "node:perf_hooks";
import { db } from "./db";
import { redis } from "./redis";

export interface CheckResult {
  ok: boolean;
  latencyMs: number | null;
  error: string | null;
}

export interface MigrationInfo {
  applied: number;
  latest: string | null;
  latestAt: Date | null;
  pending: boolean;
}

export interface HealthReport {
  status: "ok" | "degraded";
  database: CheckResult;
  redis: CheckResult;
  migrations: MigrationInfo | null;
  version: string;
  nodeVersion: string;
  uptimeSeconds: number;
  checkedAt: Date;
}

const CHECK_TIMEOUT_MS = 2_000;

async function timed(check: () => Promise<unknown>): Promise<CheckResult> {
  const started = performance.now();
  let timer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      check(),
      new Promise((_, reject) => {
        timer = setTimeout(() => {
          reject(new Error(`Zeitüberschreitung nach ${CHECK_TIMEOUT_MS} ms`));
        }, CHECK_TIMEOUT_MS);
      }),
    ]);
    return { ok: true, latencyMs: Math.round((performance.now() - started) * 10) / 10, error: null };
  } catch (error) {
    return { ok: false, latencyMs: null, error: error instanceof Error ? error.message : String(error) };
  } finally {
    clearTimeout(timer);
  }
}

interface MigrationRow {
  migration_name: string;
  finished_at: Date | null;
}

async function readMigrations(): Promise<MigrationInfo> {
  const rows = await db().$queryRaw<MigrationRow[]>`
    SELECT migration_name, finished_at FROM _prisma_migrations
    WHERE rolled_back_at IS NULL ORDER BY started_at DESC`;
  const latest = rows[0];
  return {
    applied: rows.filter((row) => row.finished_at !== null).length,
    latest: latest?.migration_name ?? null,
    latestAt: latest?.finished_at ?? null,
    pending: rows.some((row) => row.finished_at === null),
  };
}

export async function getHealthReport(): Promise<HealthReport> {
  const [database, cache] = await Promise.all([
    timed(() => db().$queryRaw`SELECT 1`),
    timed(() => redis().ping()),
  ]);
  const migrations = database.ok ? await readMigrations().catch(() => null) : null;
  return {
    status: database.ok && cache.ok ? "ok" : "degraded",
    database,
    redis: cache,
    migrations,
    version: process.env.NEXT_PUBLIC_APP_VERSION ?? "0.0.0",
    nodeVersion: process.version,
    uptimeSeconds: Math.round(process.uptime()),
    checkedAt: new Date(),
  };
}
