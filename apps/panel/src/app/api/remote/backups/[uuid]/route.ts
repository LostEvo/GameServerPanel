import { after, NextResponse, type NextRequest } from "next/server";
import { remoteBackupResultSchema } from "@gsp/shared";
import { authenticateNode } from "@/server/auth/node-token";
import { readRemoteJson, remoteError, remoteUnauthorized } from "@/server/remote";
import { applyRetention, recordBackupResult, remoteBackupDetails } from "@/server/services/backups";

export const dynamic = "force-dynamic";

type Context = { params: Promise<{ uuid: string }> };

/** GET /api/remote/backups/{uuid} – Ziel und Ausnahmen eines Backups für den Daemon */
export async function GET(request: NextRequest, context: Context) {
  const node = await authenticateNode(request.headers.get("authorization"));
  if (!node) {
    return remoteUnauthorized();
  }
  const { uuid } = await context.params;
  const details = await remoteBackupDetails(node.id, uuid);
  if (details === "not_found") {
    return remoteError(404, "backup_not_found", "Das Backup gehört nicht zu einem Server dieser Node.");
  }
  if (details === "unavailable") {
    return remoteError(
      409,
      "target_unavailable",
      "Das Backup-Ziel fehlt oder seine Zugangsdaten sind nicht lesbar.",
    );
  }
  return NextResponse.json(details, { headers: { "Cache-Control": "no-store" } });
}

/** POST /api/remote/backups/{uuid} – der Daemon meldet das Ergebnis eines Backups */
export async function POST(request: NextRequest, context: Context) {
  const node = await authenticateNode(request.headers.get("authorization"));
  if (!node) {
    return remoteUnauthorized();
  }
  const { uuid } = await context.params;
  const read = await readRemoteJson(request);
  if (!read.ok) {
    return read.response;
  }
  const parsed = remoteBackupResultSchema.safeParse(read.body);
  if (!parsed.success) {
    return remoteError(422, "invalid_body", "Erwartet { successful, bytes, checksum?, error?, params? }.");
  }
  const recorded = await recordBackupResult(node.id, uuid, parsed.data);
  if (!recorded) {
    return remoteError(404, "backup_not_found", "Das Backup gehört nicht zu einem Server dieser Node.");
  }
  if (parsed.data.successful) {
    // Aufbewahrung nach der Antwort: sie löscht über denselben Daemon, der gerade auf die Antwort wartet.
    after(() =>
      applyRetention(recorded.serverId, recorded.targetId).catch((error: unknown) => {
        console.error("Aufbewahrung fehlgeschlagen", error);
      }),
    );
  }
  return new NextResponse(null, { status: 204 });
}
