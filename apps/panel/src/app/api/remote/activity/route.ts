import { NextResponse, type NextRequest } from "next/server";
import { remoteActivitySchema } from "@gsp/shared";
import { authenticateNode } from "@/server/auth/node-token";
import { remoteError, remoteUnauthorized } from "@/server/remote";
import { recordRemoteActivity } from "@/server/services/console";

export const dynamic = "force-dynamic";

/** Höchstgröße des Rumpfs: 100 Einträge mit Befehlen bis 1000 Zeichen. */
const MAX_BODY_BYTES = 256 * 1024;

/** POST /api/remote/activity – der Daemon meldet Aktionen von Nutzern (z. B. Konsolenbefehle). */
export async function POST(request: NextRequest) {
  const node = await authenticateNode(request.headers.get("authorization"));
  if (!node) {
    return remoteUnauthorized();
  }
  const length = Number(request.headers.get("content-length") ?? "0");
  if (length > MAX_BODY_BYTES) {
    return remoteError(413, "body_too_large", "Höchstens 256 KiB pro Meldung.");
  }
  let body: unknown;
  try {
    const text = await request.text();
    if (text.length > MAX_BODY_BYTES) {
      return remoteError(413, "body_too_large", "Höchstens 256 KiB pro Meldung.");
    }
    body = JSON.parse(text);
  } catch {
    return remoteError(400, "invalid_body", "JSON erwartet.");
  }
  const parsed = remoteActivitySchema.safeParse(body);
  if (!parsed.success) {
    return remoteError(422, "invalid_body", "Erwartet { events: [...] } mit 1–100 gültigen Einträgen.");
  }
  await recordRemoteActivity(node.id, parsed.data.events);
  return new NextResponse(null, { status: 204 });
}
