import "server-only";
import { jsonError } from "./api-route";
import type { ServerResult } from "./services/servers";

/** Ergebnis einer Server-Aktion: 204 bei Erfolg, sonst Fehlercode wie im Panel. */
export function serverResultResponse(result: ServerResult): Response {
  if (result.status === "ok") {
    return new Response(null, { status: 204, headers: { "Cache-Control": "no-store" } });
  }
  if (result.status !== "error") {
    return jsonError(500, "unexpected");
  }
  switch (result.error) {
    case "not_found":
      return jsonError(404, "not_found");
    case "importing":
      return jsonError(409, "server_importing");
    case "suspended":
      return jsonError(409, "server_suspended");
    case "installing":
      return jsonError(409, "server_installing");
    case "daemon": {
      const failure = result.daemon;
      if (
        failure?.kind === "http" &&
        failure.status !== null &&
        failure.status >= 400 &&
        failure.status < 500
      ) {
        return jsonError(failure.status, failure.code ?? "daemon_error");
      }
      const unreachable = failure?.kind === "unreachable" || failure?.kind === "timeout";
      return jsonError(502, unreachable ? "daemon_unreachable" : "daemon_error");
    }
    default:
      return jsonError(409, result.error);
  }
}
