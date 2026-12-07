import { NextResponse, type NextRequest } from "next/server";
import { sftpAuthRequestSchema } from "@gsp/shared";
import { authenticateNode } from "@/server/auth/node-token";
import { remoteError, remoteUnauthorized } from "@/server/remote";
import { authenticateSftp } from "@/server/services/sftp";

export const dynamic = "force-dynamic";

const MAX_BODY_BYTES = 32 * 1024;

/**
 * POST /api/remote/sftp/auth – der Daemon prüft einen SFTP-Login. 200 mit Server, Nutzer und Datei-Rechten;
 * 403 für alles Ungültige (ohne Hinweis, was genau nicht stimmt).
 */
export async function POST(request: NextRequest) {
  const node = await authenticateNode(request.headers.get("authorization"));
  if (!node) {
    return remoteUnauthorized();
  }
  let body: unknown;
  try {
    const text = await request.text();
    if (text.length > MAX_BODY_BYTES) {
      return remoteError(413, "body_too_large", "Höchstens 32 KiB.");
    }
    body = JSON.parse(text);
  } catch {
    return remoteError(400, "invalid_body", "JSON erwartet.");
  }
  const parsed = sftpAuthRequestSchema.safeParse(body);
  if (!parsed.success) {
    return remoteError(422, "invalid_body", "Ungültige Anmeldedaten.");
  }
  const result = await authenticateSftp(node.id, parsed.data);
  if (result.status === "rate_limited") {
    const response = remoteError(429, "rate_limited", "Zu viele Anmeldeversuche.");
    response.headers.set("Retry-After", String(result.retryAfterSeconds));
    return response;
  }
  if (result.status === "denied") {
    return remoteError(403, "invalid_credentials", "Anmeldung abgelehnt.");
  }
  return NextResponse.json(result.result, { headers: { "Cache-Control": "no-store" } });
}
