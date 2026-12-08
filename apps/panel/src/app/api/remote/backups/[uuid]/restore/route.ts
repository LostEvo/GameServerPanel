import { NextResponse, type NextRequest } from "next/server";
import { remoteRestoreResultSchema } from "@gsp/shared";
import { authenticateNode } from "@/server/auth/node-token";
import { readRemoteJson, remoteError, remoteUnauthorized } from "@/server/remote";
import { recordRestoreResult } from "@/server/services/backups";

export const dynamic = "force-dynamic";

/** POST /api/remote/backups/{uuid}/restore – der Daemon meldet das Ergebnis einer Wiederherstellung */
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
  const parsed = remoteRestoreResultSchema.safeParse(read.body);
  if (!parsed.success) {
    return remoteError(422, "invalid_body", "Erwartet { successful, skipped, error?, params? }.");
  }
  if (!(await recordRestoreResult(node.id, uuid, parsed.data))) {
    return remoteError(404, "backup_not_found", "Das Backup gehört nicht zu einem Server dieser Node.");
  }
  return new NextResponse(null, { status: 204 });
}
