import { NextResponse } from "next/server";
import { canServer, resolveServerAccess } from "@/server/auth/server-access";
import { getCurrentSession } from "@/server/auth/session";
import { getInstallLog } from "@/server/services/servers";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };

/** Ausgabe des Install-Skripts; braucht das Recht, die Konsole zu lesen. */
export async function GET(_request: Request, context: { params: Promise<{ shortId: string }> }) {
  const current = await getCurrentSession();
  if (!current || current.session.mfaPending) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401, headers: NO_STORE });
  }
  const { shortId } = await context.params;
  const access = await resolveServerAccess(current, shortId);
  if (!access || !canServer(access, "control.console.read")) {
    return NextResponse.json({ error: "not_found" }, { status: 404, headers: NO_STORE });
  }
  const result = await getInstallLog(access.server.id);
  if (!result) {
    return NextResponse.json({ error: "not_found" }, { status: 404, headers: NO_STORE });
  }
  return NextResponse.json(
    { running: result.log?.running ?? false, lines: result.log?.lines ?? null },
    { headers: NO_STORE },
  );
}
