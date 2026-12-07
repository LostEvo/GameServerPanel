import "server-only";
import { displayState, type ServerStateResponse } from "@/lib/server-state";
import { canServer, type ServerAccess } from "./auth/server-access";
import { daemonFailureMessage } from "./server-messages";
import { getLiveServerState } from "./services/servers";

/** Live-Zustand für Seite und Abfrage-Endpunkt; Konsole nur mit Recht control.console.read. */
export async function loadServerStateResponse(
  access: Pick<ServerAccess, "server" | "permissions">,
): Promise<ServerStateResponse | null> {
  const withConsole = canServer(access, "control.console.read");
  const live = await getLiveServerState(access.server.id, withConsole);
  if (!live) {
    return null;
  }
  const failure = live.failure;
  const failureMessage =
    failure && failure.kind !== "unreachable" && failure.kind !== "timeout"
      ? await daemonFailureMessage(failure)
      : null;
  return {
    state: displayState(live.panelStatus, live.daemon),
    crashes: live.daemon?.crashes ?? 0,
    exitCode: live.daemon?.exitCode ?? null,
    lastError: live.daemon?.lastError ?? null,
    diskBytes: live.daemon?.diskBytes ?? null,
    console: withConsole ? live.console.slice(-100) : null,
    failure: failure ? (failure.code ?? failure.kind) : null,
    failureMessage,
  };
}
