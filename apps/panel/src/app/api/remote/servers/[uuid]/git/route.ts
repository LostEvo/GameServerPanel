import { NextResponse, type NextRequest } from "next/server";
import { remoteGitSyncSchema } from "@gsp/shared";
import { authenticateNode } from "@/server/auth/node-token";
import { remoteError, remoteUnauthorized } from "@/server/remote";
import { recordGitSync } from "@/server/services/git-repos";

export const dynamic = "force-dynamic";

/** POST /api/remote/servers/{uuid}/git – der Daemon meldet den GitHub-Abgleich vor einem Start. */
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
  const parsed = remoteGitSyncSchema.safeParse(body);
  if (!parsed.success) {
    return remoteError(400, "invalid_body", "Erwartet { results: [{ id, commit, changed, error, at }] }.");
  }
  if (!(await recordGitSync(node.id, uuid, parsed.data))) {
    return remoteError(404, "server_not_found", "Der Server gehört nicht zu dieser Node.");
  }
  return new NextResponse(null, { status: 204 });
}
