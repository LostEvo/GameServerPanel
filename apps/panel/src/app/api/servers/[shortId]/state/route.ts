import { NextResponse } from "next/server";
import { resolveServerAccess } from "@/server/auth/server-access";
import { getCurrentSession } from "@/server/auth/session";
import { loadServerStateResponse } from "@/server/live-state";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };

/** Live-Zustand eines Servers für die Oberfläche; fremde Server sind nicht von fehlenden unterscheidbar. */
export async function GET(_request: Request, context: { params: Promise<{ shortId: string }> }) {
  const current = await getCurrentSession();
  if (!current || current.session.mfaPending) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401, headers: NO_STORE });
  }
  const { shortId } = await context.params;
  const access = await resolveServerAccess(current, shortId);
  const body = access ? await loadServerStateResponse(access) : null;
  if (!body) {
    return NextResponse.json({ error: "not_found" }, { status: 404, headers: NO_STORE });
  }
  return NextResponse.json(body, { headers: NO_STORE });
}
