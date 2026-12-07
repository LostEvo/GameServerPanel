import { NextResponse } from "next/server";
import { getHealthReport } from "@/server/health";

export const dynamic = "force-dynamic";

/** Für Docker-Healthchecks und Monitoring: 200 bei "ok", 503 bei "degraded". Enthält keine Geheimnisse. */
export async function GET() {
  const report = await getHealthReport();
  return NextResponse.json(
    {
      status: report.status,
      version: report.version,
      checks: {
        database: { ok: report.database.ok, latencyMs: report.database.latencyMs },
        redis: { ok: report.redis.ok, latencyMs: report.redis.latencyMs },
        migrations: report.migrations
          ? { applied: report.migrations.applied, pending: report.migrations.pending }
          : null,
      },
      checkedAt: report.checkedAt.toISOString(),
    },
    {
      status: report.status === "ok" ? 200 : 503,
      headers: { "Cache-Control": "no-store" },
    },
  );
}
