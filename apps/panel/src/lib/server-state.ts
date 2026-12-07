import type { DaemonServerState, PowerAction, ServerPermission } from "@gsp/shared";

/** Panel-Status eines Servers (ServerStatus aus der Datenbank), ohne Abhängigkeit vom Prisma-Client. */
export type PanelServerStatus =
  | "installing"
  | "install_failed"
  | "reinstall_failed"
  | "suspended"
  | "restoring"
  | "transferring"
  | "importing";

export type DisplayState =
  PanelServerStatus | "offline" | "starting" | "running" | "stopping" | "unreachable";

/** Zustand für die Anzeige: Installation und Sperre aus dem Panel haben Vorrang vor dem Daemon. */
export function displayState(
  panelStatus: PanelServerStatus | null,
  daemon: DaemonServerState | null,
): DisplayState {
  if (panelStatus === "suspended") {
    return "suspended";
  }
  if (daemon?.installing || panelStatus === "installing") {
    return "installing";
  }
  if (panelStatus !== null) {
    return panelStatus;
  }
  return daemon ? daemon.state : "unreachable";
}

export type StateTone = "positive" | "negative" | "warning" | "info" | "neutral";

export function stateTone(state: DisplayState): StateTone {
  switch (state) {
    case "running":
      return "positive";
    case "starting":
    case "stopping":
    case "installing":
    case "restoring":
    case "transferring":
    case "importing":
      return "info";
    case "install_failed":
    case "reinstall_failed":
    case "unreachable":
      return "negative";
    case "suspended":
      return "warning";
    case "offline":
      return "neutral";
  }
}

/** Ob ein Zustand bald wechselt; die Oberfläche fragt dann häufiger nach. */
export function isTransitional(state: DisplayState): boolean {
  return state === "starting" || state === "stopping" || state === "installing";
}

export const POWER_PERMISSIONS: Record<PowerAction, ServerPermission> = {
  start: "control.start",
  stop: "control.stop",
  restart: "control.restart",
  kill: "control.kill",
};

/** Welche Power-Aktionen im aktuellen Zustand sinnvoll sind. */
export function availablePowerActions(state: DisplayState): Record<PowerAction, boolean> {
  const blocked =
    state === "installing" ||
    state === "install_failed" ||
    state === "reinstall_failed" ||
    state === "suspended" ||
    state === "unreachable" ||
    state === "restoring" ||
    state === "transferring" ||
    state === "importing";
  return {
    start: !blocked && state === "offline",
    restart: !blocked && (state === "running" || state === "starting" || state === "offline"),
    stop: !blocked && (state === "running" || state === "starting"),
    kill: !blocked && (state === "running" || state === "starting" || state === "stopping"),
  };
}

/** Antwort von GET /api/servers/{shortId}/state */
export interface ServerStateResponse {
  state: DisplayState;
  crashes: number;
  exitCode: number | null;
  lastError: string | null;
  diskBytes: number | null;
  /** nur mit Recht control.console.read */
  console: string[] | null;
  failure: string | null;
  /** Übersetzte Meldung, wenn die Node antwortet, aber nicht wie erwartet (Token, Version, HTTP-Fehler) */
  failureMessage: string | null;
}
