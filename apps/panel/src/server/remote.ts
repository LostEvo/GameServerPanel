import "server-only";
import { NextResponse } from "next/server";

/** Antworten der Remote-API im Fehlerformat des Daemons ({ error, message }). */
export function remoteError(status: number, error: string, message: string) {
  return NextResponse.json({ error, message }, { status, headers: { "Cache-Control": "no-store" } });
}

export function remoteUnauthorized() {
  const response = remoteError(401, "unauthorized", "Node-Token fehlt oder ist ungültig.");
  response.headers.set("WWW-Authenticate", 'Bearer realm="gsp-panel"');
  return response;
}

/** Höchstgröße eines Rumpfs der Remote-API für Backups (Ergebnis mit erneuertem OAuth-Token) */
const REMOTE_BODY_MAX_BYTES = 64 * 1024;

/** Liest JSON aus einer Meldung des Daemons; bei Fehlern direkt die Antwort. */
export async function readRemoteJson(
  request: Request,
): Promise<{ ok: true; body: unknown } | { ok: false; response: Response }> {
  if (Number(request.headers.get("content-length") ?? "0") > REMOTE_BODY_MAX_BYTES) {
    return { ok: false, response: remoteError(413, "body_too_large", "Höchstens 64 KiB.") };
  }
  try {
    const text = await request.text();
    if (text.length > REMOTE_BODY_MAX_BYTES) {
      return { ok: false, response: remoteError(413, "body_too_large", "Höchstens 64 KiB.") };
    }
    return { ok: true, body: JSON.parse(text) as unknown };
  } catch {
    return { ok: false, response: remoteError(400, "invalid_body", "JSON erwartet.") };
  }
}
