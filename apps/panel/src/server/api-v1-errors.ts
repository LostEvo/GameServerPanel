import "server-only";
import { jsonError } from "./api-route";
import type { BackupError, BackupResult } from "./services/backups";
import type { DaemonFailure, ServerResult } from "./services/servers";

function daemonFailureResponse(failure: DaemonFailure | undefined): Response {
  if (failure?.kind === "http" && failure.status !== null && failure.status >= 400 && failure.status < 500) {
    return jsonError(failure.status, failure.code ?? "daemon_error");
  }
  const unreachable = failure?.kind === "unreachable" || failure?.kind === "timeout";
  return jsonError(502, unreachable ? "daemon_unreachable" : "daemon_error", failure?.message);
}

const BACKUP_ERROR_CODES: Record<Exclude<BackupError, "not_found">, string> = {
  disabled: "backups_disabled",
  limit: "backup_limit_reached",
  busy: "backup_running",
  locked: "backup_locked",
  not_successful: "backup_not_successful",
  suspended: "server_suspended",
  installing: "server_installing",
  importing: "server_importing",
  restoring: "server_restoring",
  target_unavailable: "backup_target_unavailable",
};

/** Fehler einer Backup-Aktion als API-Antwort; bei Erfolg liefert der Aufrufer selbst die Antwort. */
export function backupErrorResponse(result: Exclude<BackupResult<unknown>, { status: "ok" }>): Response {
  if (result.status === "daemon") {
    return daemonFailureResponse(result.failure);
  }
  return result.error === "not_found"
    ? jsonError(404, "not_found")
    : jsonError(409, BACKUP_ERROR_CODES[result.error]);
}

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
    case "daemon":
      return daemonFailureResponse(result.daemon);
    default:
      return jsonError(409, result.error);
  }
}
