import { NextResponse } from "next/server";
import { LOG_DATE_PATTERN } from "@gsp/shared";
import { canServer, resolveServerAccess } from "@/server/auth/server-access";
import { getCurrentSession } from "@/server/auth/session";
import { openConsoleLog } from "@/server/services/console";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };

/** GET /api/servers/{shortId}/logs/{date}/download – Konsolen-Log eines Tages als Textdatei (logs.download). */
export async function GET(
  _request: Request,
  context: { params: Promise<{ shortId: string; date: string }> },
) {
  const current = await getCurrentSession();
  if (!current || current.session.mfaPending) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401, headers: NO_STORE });
  }
  const { shortId, date } = await context.params;
  const access = await resolveServerAccess(current, shortId);
  if (!access || !LOG_DATE_PATTERN.test(date)) {
    return NextResponse.json({ error: "not_found" }, { status: 404, headers: NO_STORE });
  }
  if (!canServer(access, "logs.download")) {
    return NextResponse.json({ error: "forbidden" }, { status: 403, headers: NO_STORE });
  }
  const result = await openConsoleLog(access.server.id, date);
  if (!result) {
    return NextResponse.json({ error: "not_found" }, { status: 404, headers: NO_STORE });
  }
  if (!result.ok) {
    const status = result.failure.code === "log_not_found" ? 404 : 502;
    return NextResponse.json(
      { error: result.failure.code ?? result.failure.kind },
      { status, headers: NO_STORE },
    );
  }
  const filename = `${access.server.shortId}-console-${date}.log`;
  return new NextResponse(result.response.body, {
    headers: {
      ...NO_STORE,
      "Content-Type": "text/plain; charset=utf-8",
      "Content-Disposition": `attachment; filename="${filename}"`,
      "X-Content-Type-Options": "nosniff",
    },
  });
}
