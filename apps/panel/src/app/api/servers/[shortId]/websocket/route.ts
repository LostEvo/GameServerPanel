import { NextResponse, type NextRequest } from "next/server";
import { resolveServerAccess } from "@/server/auth/server-access";
import { getCurrentSession } from "@/server/auth/session";
import { env } from "@/server/env";
import { rateLimit } from "@/server/rate-limit";
import { issueConsoleTicket } from "@/server/services/console";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };

/** Tokens pro Nutzer und Minute: Seitenaufrufe, Wiederverbinden und Erneuerung alle 10 Minuten. */
const TICKETS_PER_MINUTE = 60;

/** Nur Anfragen von der eigenen Oberfläche; schützt zusätzlich zu SameSite-Cookies vor CSRF. */
function sameOrigin(request: NextRequest): boolean {
  const origin = request.headers.get("origin");
  if (origin) {
    return origin === new URL(env().APP_URL).origin;
  }
  return request.headers.get("sec-fetch-site") === "same-origin";
}

/**
 * POST /api/servers/{shortId}/websocket – Token und Adresse für die Konsole. Der Browser verbindet sich damit
 * direkt mit dem Daemon; fremde Server sind nicht von fehlenden unterscheidbar.
 */
export async function POST(request: NextRequest, context: { params: Promise<{ shortId: string }> }) {
  if (!sameOrigin(request)) {
    return NextResponse.json({ error: "forbidden" }, { status: 403, headers: NO_STORE });
  }
  const current = await getCurrentSession();
  if (!current || current.session.mfaPending) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401, headers: NO_STORE });
  }
  const limit = await rateLimit(`console-ticket:${current.user.id}`, TICKETS_PER_MINUTE, 60);
  if (!limit.allowed) {
    return NextResponse.json(
      { error: "rate_limited" },
      { status: 429, headers: { ...NO_STORE, "Retry-After": String(limit.retryAfterSeconds) } },
    );
  }
  const { shortId } = await context.params;
  const access = await resolveServerAccess(current, shortId);
  if (!access) {
    return NextResponse.json({ error: "not_found" }, { status: 404, headers: NO_STORE });
  }
  const result = await issueConsoleTicket(access);
  if (result.status === "error") {
    return NextResponse.json(
      { error: result.error },
      { status: result.error === "suspended" ? 409 : 404, headers: NO_STORE },
    );
  }
  return NextResponse.json(result.ticket, { headers: NO_STORE });
}
