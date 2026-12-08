import "server-only";
import { NextResponse, type NextRequest } from "next/server";
import { jsonError, NO_STORE } from "./api-route";
import type { FileResult } from "./services/files";

/** Daemon-Fehler: Codes des Daemons (z. B. file_denied) gehen durch, Verbindungsfehler werden zu 502. */
export function fileResponse<T>(result: FileResult<T>, status = 200): NextResponse {
  if (result.ok) {
    return NextResponse.json(result.data, { status, headers: NO_STORE });
  }
  if (result.error === "not_found") {
    return jsonError(404, "not_found");
  }
  if (result.error !== "daemon") {
    return jsonError(409, result.error === "suspended" ? "server_suspended" : "server_importing");
  }
  const { failure } = result;
  if (failure.kind === "http" && failure.status !== null && failure.status >= 400 && failure.status < 500) {
    return jsonError(failure.status, failure.code ?? "daemon_error");
  }
  const code =
    failure.kind === "unreachable" || failure.kind === "timeout" ? "daemon_unreachable" : "daemon_error";
  return jsonError(502, code);
}

/** Liest den Rumpf, bricht aber ab, sobald er größer als erlaubt ist. */
export async function readLimited(request: NextRequest, limit: number): Promise<string | null> {
  const declared = Number(request.headers.get("content-length") ?? "0");
  if (declared > limit) {
    return null;
  }
  if (!request.body) {
    return "";
  }
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}
