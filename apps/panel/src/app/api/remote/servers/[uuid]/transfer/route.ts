import { NextResponse, type NextRequest } from "next/server";
import { remoteTransferResultSchema } from "@gsp/shared";
import { authenticateNode } from "@/server/auth/node-token";
import { readRemoteJson, remoteError, remoteUnauthorized } from "@/server/remote";
import { recordTransferResult } from "@/server/services/transfers";

export const dynamic = "force-dynamic";

/**
 * POST /api/remote/servers/{uuid}/transfer – Ergebnis eines Transfers. Die Ziel-Node meldet Erfolg oder
 * Fehler, die Quell-Node nur Fehler (Verbindung, Packen).
 */
export async function POST(request: NextRequest, context: { params: Promise<{ uuid: string }> }) {
  const node = await authenticateNode(request.headers.get("authorization"));
  if (!node) {
    return remoteUnauthorized();
  }
  const { uuid } = await context.params;
  const read = await readRemoteJson(request);
  if (!read.ok) {
    return read.response;
  }
  const parsed = remoteTransferResultSchema.safeParse(read.body);
  if (!parsed.success) {
    return remoteError(400, "invalid_body", "Erwartet { successful: boolean, error?: string }.");
  }
  if (!(await recordTransferResult(node.id, uuid, parsed.data))) {
    return remoteError(404, "server_not_found", "Kein Transfer dieses Servers mit dieser Node.");
  }
  return new NextResponse(null, { status: 204 });
}
