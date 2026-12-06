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
