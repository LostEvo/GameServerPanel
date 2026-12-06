import { NextResponse, type NextRequest } from "next/server";
import { remoteInstallResultSchema } from "@gsp/shared";
import { authenticateNode } from "@/server/auth/node-token";
import { remoteError, remoteUnauthorized } from "@/server/remote";
import { recordInstallResult } from "@/server/services/servers";

export const dynamic = "force-dynamic";

/** POST /api/remote/servers/{uuid}/install – der Daemon meldet das Ergebnis einer Installation. */
export async function POST(request: NextRequest, context: { params: Promise<{ uuid: string }> }) {
  const node = await authenticateNode(request.headers.get("authorization"));
  if (!node) {
    return remoteUnauthorized();
  }
  const { uuid } = await context.params;
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return remoteError(400, "invalid_body", "JSON erwartet.");
  }
  const parsed = remoteInstallResultSchema.safeParse(body);
  if (!parsed.success) {
    return remoteError(400, "invalid_body", "Erwartet { successful: boolean, reinstall: boolean }.");
  }
  if (!(await recordInstallResult(node.id, uuid, parsed.data))) {
    return remoteError(404, "server_not_found", "Der Server gehört nicht zu dieser Node.");
  }
  return new NextResponse(null, { status: 204 });
}
