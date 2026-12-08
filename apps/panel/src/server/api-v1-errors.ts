import "server-only";
import { jsonError } from "./api-route";
import type { BackupError, BackupResult } from "./services/backups";
import type { DatabaseError, DatabaseResult } from "./services/databases";
import type { ScheduleError, ScheduleResult } from "./services/schedules";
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
  transferring: "server_transferring",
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
    case "transferring":
      return jsonError(409, "server_transferring");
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

const SCHEDULE_ERROR_CODES: Record<Exclude<ScheduleError, "not_found">, string> = {
  limit: "schedule_limit_reached",
  task_limit: "task_limit_reached",
  processing: "schedule_running",
  no_tasks: "schedule_has_no_tasks",
  task_forbidden: "task_forbidden",
  target_not_found: "backup_target_not_found",
};

/** Fehler einer Zeitplan-Aktion als API-Antwort */
export function scheduleErrorResponse(result: Exclude<ScheduleResult<unknown>, { status: "ok" }>): Response {
  if (result.error === "not_found") {
    return jsonError(404, "not_found");
  }
  if (result.error === "task_forbidden") {
    return jsonError(403, SCHEDULE_ERROR_CODES.task_forbidden);
  }
  return jsonError(result.error === "target_not_found" ? 422 : 409, SCHEDULE_ERROR_CODES[result.error]);
}

const DATABASE_ERROR_CODES: Record<Exclude<DatabaseError, "not_found">, { status: number; code: string }> = {
  disabled: { status: 409, code: "databases_disabled" },
  limit: { status: 409, code: "database_limit_reached" },
  no_host: { status: 409, code: "no_database_host" },
  exists: { status: 409, code: "database_exists" },
  host_unreachable: { status: 502, code: "database_host_unreachable" },
  host_error: { status: 502, code: "database_host_error" },
};

/** Fehler einer Datenbank-Aktion als API-Antwort */
export function databaseErrorResponse(result: Exclude<DatabaseResult<unknown>, { status: "ok" }>): Response {
  if (result.error === "not_found") {
    return jsonError(404, "not_found");
  }
  const { status, code } = DATABASE_ERROR_CODES[result.error];
  return jsonError(status, code, result.detail);
}
