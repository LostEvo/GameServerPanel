import { DAEMON_API_VERSION } from "@gsp/shared";

/**
 * Warum der Browser keine Konsolenverbindung zum Daemon bekommt. Der Browser verrät bei einem gescheiterten
 * WebSocket-Handshake keinen Grund; deshalb fragt die Diagnose den Health-Endpunkt des Daemons direkt ab.
 */
export type ConsoleDiagnosisKind =
  /** ws:// von einer https-Seite: Der Browser blockiert unverschlüsselte Verbindungen */
  | "mixed_content"
  /** Keine Antwort: DNS, Firewall, Port, ungültiges Zertifikat oder interne Adresse */
  | "unreachable"
  /** Antwort mit Fehlerstatus, meist der Reverse-Proxy (z. B. 502, wenn der Daemon nicht läuft) */
  | "http_error"
  /** Der Daemon kennt die Diagnose nicht oder spricht eine ältere API-Version */
  | "daemon_outdated"
  /** Der Daemon lehnt Verbindungen von dieser Seite ab: panel_url in der Node-Konfiguration passt nicht */
  | "origin"
  /** Der Daemon ist erreichbar und erlaubt die Seite, nur der WebSocket kommt nicht durch (Proxy) */
  | "websocket";

export interface ConsoleDiagnosis {
  kind: ConsoleDiagnosisKind;
  /** Adresse des Daemons, wie der Browser sie aufruft (ohne Pfad) */
  base: string;
  /** Origin dieser Seite */
  origin: string;
  status: number | null;
}

export interface DiagnoseOptions {
  /** Origin und Protokoll der Seite, z. B. window.location */
  page: { origin: string; protocol: string };
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

function healthBody(value: unknown): { apiVersion: number | null; originAllowed: boolean | null } {
  if (typeof value !== "object" || value === null) {
    return { apiVersion: null, originAllowed: null };
  }
  const record = value as Record<string, unknown>;
  return {
    apiVersion: typeof record.apiVersion === "number" ? record.apiVersion : null,
    originAllowed: typeof record.originAllowed === "boolean" ? record.originAllowed : null,
  };
}

/** Prüft vom Browser aus, woran die Konsolenverbindung zu `socketUrl` scheitert. */
export async function diagnoseConsoleConnection(
  socketUrl: string,
  options: DiagnoseOptions,
): Promise<ConsoleDiagnosis> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? 5000;
  const target = new URL(socketUrl);
  const httpProtocol = target.protocol === "wss:" ? "https:" : "http:";
  const base = `${httpProtocol}//${target.host}`;
  const result = (kind: ConsoleDiagnosisKind, status: number | null = null): ConsoleDiagnosis => ({
    kind,
    base,
    origin: options.page.origin,
    status,
  });

  if (options.page.protocol === "https:" && target.protocol === "ws:") {
    return result("mixed_content");
  }
  let response: Response;
  try {
    response = await fetchImpl(`${base}/api/health`, {
      mode: "cors",
      cache: "no-store",
      credentials: "omit",
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch {
    // Ältere Daemons erlauben kein CORS: Kommt eine undurchsichtige Antwort, ist die Node erreichbar.
    try {
      await fetchImpl(`${base}/api/health`, {
        mode: "no-cors",
        cache: "no-store",
        credentials: "omit",
        signal: AbortSignal.timeout(timeoutMs),
      });
      return result("daemon_outdated");
    } catch {
      return result("unreachable");
    }
  }
  if (!response.ok) {
    return result("http_error", response.status);
  }
  const health = healthBody(await response.json().catch(() => null));
  if (health.apiVersion === null || health.apiVersion < DAEMON_API_VERSION) {
    return result("daemon_outdated");
  }
  if (health.originAllowed === false) {
    return result("origin");
  }
  return result("websocket");
}
