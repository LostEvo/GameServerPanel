import { createReadStream } from "node:fs";
import { Readable } from "node:stream";
import { NextResponse, type NextRequest } from "next/server";
import { authenticateNode } from "@/server/auth/node-token";
import { remoteError, remoteUnauthorized } from "@/server/remote";
import { daemonUpdateFile } from "@/server/services/updates";

export const dynamic = "force-dynamic";

/** GET /api/remote/daemon/files/{name} – Binary bzw. Unit für das Update des Daemons (nur aus dem Manifest). */
export async function GET(request: NextRequest, context: { params: Promise<{ name: string }> }) {
  const node = await authenticateNode(request.headers.get("authorization"));
  if (!node) {
    return remoteUnauthorized();
  }
  const { name } = await context.params;
  const file = await daemonUpdateFile(name);
  if (!file) {
    return remoteError(404, "not_found", "Diese Datei bietet das Panel nicht an.");
  }
  const stream = Readable.toWeb(createReadStream(file.path)) as ReadableStream<Uint8Array>;
  return new NextResponse(stream, {
    headers: {
      "Content-Type": "application/octet-stream",
      "Content-Length": String(file.size),
      "Cache-Control": "no-store",
    },
  });
}
