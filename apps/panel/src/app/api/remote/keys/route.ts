import { NextResponse, type NextRequest } from "next/server";
import { authenticateNode } from "@/server/auth/node-token";
import { remoteUnauthorized } from "@/server/remote";
import { daemonPublicKeys } from "@/server/services/console";

export const dynamic = "force-dynamic";

/** GET /api/remote/keys – öffentliche Schlüssel, mit denen der Daemon Konsolen-Tokens prüft. */
export async function GET(request: NextRequest) {
  const node = await authenticateNode(request.headers.get("authorization"));
  if (!node) {
    return remoteUnauthorized();
  }
  return NextResponse.json(daemonPublicKeys(), { headers: { "Cache-Control": "no-store" } });
}
