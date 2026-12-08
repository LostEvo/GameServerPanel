import "server-only";
import { getTranslations } from "next-intl/server";
import type { RuleViolation } from "@gsp/shared";
import type { ActionState } from "@/lib/action-state";
import type { DaemonFailure, ServerError } from "./services/servers";

const DAEMON_CODES = new Set([
  "server_not_found",
  "server_installing",
  "server_restoring",
  "server_suspended",
  "server_not_running",
  "server_running",
  "disk_exceeded",
  "docker_unavailable",
  "server_importing",
  "server_transferring",
  "file_jobs_running",
  "import_unavailable",
  "import_source_missing",
  "import_source_invalid",
  "import_pelican_running",
  "import_target_not_empty",
  "import_invalid_state",
  "import_busy",
  "backup_running",
  "backup_restoring",
  "backup_not_found",
  "backup_missing",
  "backups_disabled",
  "panel_unavailable",
  "transfer_running",
  "transfer_server_exists",
  "transfer_target_not_empty",
  "transfer_invalid_state",
  "transfer_failed",
  "transfers_disabled",
]);

/** Verständliche Meldung für einen Fehler des Daemons; bekannte Fehlercodes haben Vorrang. */
export async function daemonFailureMessage(failure: DaemonFailure): Promise<string> {
  const t = await getTranslations("servers.daemonErrors");
  if (failure.code && DAEMON_CODES.has(failure.code)) {
    return t(failure.code as Parameters<typeof t>[0]);
  }
  if (failure.kind === "http") {
    return t("http", { status: failure.status ?? 0, message: failure.message });
  }
  return t(failure.kind);
}

export async function serverErrorMessage(error: ServerError, daemon?: DaemonFailure): Promise<string> {
  if (error === "daemon" && daemon) {
    return daemonFailureMessage(daemon);
  }
  const t = await getTranslations("servers.errors");
  return t(error);
}

/** Feldfehler für Variablen ("variables.<ENV>") aus Regelverletzungen. */
export async function variableFieldErrors(
  violations: Record<string, RuleViolation>,
): Promise<Record<string, string>> {
  const t = await getTranslations("eggRules");
  const result: Record<string, string> = {};
  for (const [envName, violation] of Object.entries(violations)) {
    result[`variables.${envName}`] = t(violation.key, violation.params);
  }
  return result;
}

/** Erfolgsmeldung nach dem Speichern; ist der Daemon nicht erreichbar, mit Hinweis auf spätere Übernahme. */
export async function savedState(message: string, pending: DaemonFailure | null): Promise<ActionState> {
  if (!pending) {
    return { status: "success", message };
  }
  const t = await getTranslations("servers");
  return { status: "success", message: `${message} ${t("syncPending")}` };
}
