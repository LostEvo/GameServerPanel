import { NextResponse, type NextRequest } from "next/server";
import { REMOTE_SERVERS_PAGE_SIZE } from "@gsp/shared";
import { authenticateNode } from "@/server/auth/node-token";
import { remoteError, remoteUnauthorized } from "@/server/remote";
import { remoteServerPage } from "@/server/services/servers";

export const dynamic = "force-dynamic";

/** GET /api/remote/servers?page=N – Konfigurationen aller Server der anfragenden Node (Daemon-Start). */
export async function GET(request: NextRequest) {
  const node = await authenticateNode(request.headers.get("authorization"));
  if (!node) {
    return remoteUnauthorized();
  }
  const rawPage = request.nextUrl.searchParams.get("page") ?? "1";
  const page = /^\d{1,6}$/.test(rawPage) ? Number(rawPage) : 0;
  if (page < 1) {
    return remoteError(400, "invalid_page", "page muss eine positive Zahl sein.");
  }
  const result = await remoteServerPage(node.id, page, REMOTE_SERVERS_PAGE_SIZE);
  return NextResponse.json(result, { headers: { "Cache-Control": "no-store" } });
}
