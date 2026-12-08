import type { ConsoleDiagnosis } from "./console-diagnosis";
import {
  WS_CLOSE_CODES,
  wsServerMessageSchema,
  type DaemonServerState,
  type DaemonServerStats,
  type WsServerMessage,
} from "@gsp/shared";

/** Antwort von POST /api/servers/{shortId}/websocket */
export interface ConsoleTicket {
  token: string;
  url: string;
  expiresAt: string;
  permissions: string[];
}

export type TicketResult =
  | { ok: true; ticket: ConsoleTicket }
  /** retry: vorübergehend (Netz, Rate-Limit); sonst endgültig */
  | {
      ok: false;
      reason: "signed_out" | "not_found" | "suspended" | "importing" | "unavailable";
      retry: boolean;
    };

export type ConnectionState = "connecting" | "open" | "reconnecting" | "closed";

/** Warum die Verbindung endgültig beendet ist. */
export type ClosedReason = "suspended" | "importing" | "deleted" | "signed_out" | "not_found";

export interface StatsPoint {
  ts: number;
  cpu: number;
  memoryBytes: number;
}

export interface SocketSnapshot {
  connection: ConnectionState;
  closedReason: ClosedReason | null;
  /** Versuche seit der letzten erfolgreichen Verbindung */
  attempts: number;
  permissions: string[];
  status: DaemonServerState | null;
  stats: DaemonServerStats | null;
  /** Live-Werte der letzten Minute für Sparklines, älteste zuerst */
  history: StatsPoint[];
  /** Netzwerk in Byte pro Sekunde, aus den letzten beiden Zählerständen */
  rates: { rx: number; tx: number } | null;
  /** Letzte Fehlermeldung des Daemons (z. B. zu einem Befehl) */
  error: { code: string; message: string; at: number } | null;
  /** Ursache, wenn mehrere Verbindungsversuche gescheitert sind (siehe console-diagnosis.ts) */
  diagnosis: ConsoleDiagnosis | null;
}

export const INITIAL_SNAPSHOT: SocketSnapshot = {
  connection: "connecting",
  closedReason: null,
  attempts: 0,
  permissions: [],
  status: null,
  stats: null,
  history: [],
  rates: null,
  error: null,
  diagnosis: null,
};

export type LineKind = "console" | "install";

export interface ConsoleSocketHandlers {
  /** Verlauf nach jedem (Wieder-)Verbinden; ersetzt alles bisher Angezeigte. */
  onHistory(install: string[], console: string[]): void;
  /** Neue Zeilen */
  onLines(kind: LineKind, lines: string[]): void;
  onSnapshot(snapshot: SocketSnapshot): void;
}

/** Minimale WebSocket-Schnittstelle, damit Tests eine Attrappe einsetzen können. */
export interface SocketLike {
  readyState: number;
  onopen: ((event: unknown) => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  onclose: ((event: { code: number; reason: string }) => void) | null;
  onerror: ((event: unknown) => void) | null;
  send(data: string): void;
  close(code?: number, reason?: string): void;
}

/** Echter WebSocket des Browsers hinter der schmalen Schnittstelle. Wirft bei verbotenen Adressen sofort. */
export function browserSocket(url: string): SocketLike {
  const socket = new WebSocket(url);
  const adapter: SocketLike = {
    get readyState() {
      return socket.readyState;
    },
    onopen: null,
    onmessage: null,
    onclose: null,
    onerror: null,
    send: (data) => {
      socket.send(data);
    },
    close: (code, reason) => {
      socket.close(code, reason);
    },
  };
  socket.onopen = (event) => adapter.onopen?.(event);
  socket.onmessage = (event: MessageEvent<unknown>) => adapter.onmessage?.({ data: event.data });
  socket.onclose = (event) => adapter.onclose?.({ code: event.code, reason: event.reason });
  socket.onerror = (event) => adapter.onerror?.(event);
  return adapter;
}

export interface ConsoleSocketOptions {
  fetchTicket: () => Promise<TicketResult>;
  createSocket: (url: string) => SocketLike;
  /** Ermittelt nach mehreren gescheiterten Versuchen einmal die Ursache; ohne: keine Diagnose */
  diagnose?: (url: string) => Promise<ConsoleDiagnosis>;
  now?: () => number;
  schedule?: (callback: () => void, ms: number) => unknown;
  cancel?: (handle: unknown) => void;
}

const OPEN = 1;
/** Wartezeiten zwischen Verbindungsversuchen; der letzte Wert gilt für alle weiteren. */
export const RECONNECT_DELAYS_MS = [1000, 2000, 5000, 10_000, 30_000] as const;
export const STATS_HISTORY_MS = 60_000;
/** Ab so vielen gescheiterten Versuchen sucht die Konsole nach der Ursache */
export const DIAGNOSE_AFTER_ATTEMPTS = 3;

export function reconnectDelay(attempt: number): number {
  return RECONNECT_DELAYS_MS[Math.min(attempt, RECONNECT_DELAYS_MS.length - 1)] ?? 30_000;
}

/** Was nach einem Close-Code passiert: endgültig schließen oder (sofort bzw. verzögert) neu verbinden. */
export function closeAction(code: number): { final: ClosedReason } | { reconnect: "now" | "later" } {
  switch (code) {
    case WS_CLOSE_CODES.serverDeleted:
      return { final: "deleted" };
    case WS_CLOSE_CODES.suspended:
      return { final: "suspended" };
    // Token abgelaufen oder gesperrt, Verbindung zu langsam: mit neuem Token sofort wieder verbinden.
    // Fehlt das Recht inzwischen, lehnt das Panel das neue Token ab.
    case WS_CLOSE_CODES.tokenExpired:
    case WS_CLOSE_CODES.tokenRevoked:
    case WS_CLOSE_CODES.lagging:
      return { reconnect: "now" };
    default:
      return { reconnect: "later" };
  }
}

/** Fügt einen Live-Wert an und verwirft Werte, die älter als eine Minute sind. */
/** Rate zwischen zwei Zählerständen; null beim ersten Wert oder wenn die Zähler zurückspringen (Neustart). */
export function counterRates(
  previous: { ts: number; rx: number; tx: number } | null,
  current: { ts: number; rx: number; tx: number },
): { rx: number; tx: number } | null {
  if (!previous || current.ts <= previous.ts || current.rx < previous.rx || current.tx < previous.tx) {
    return null;
  }
  const seconds = (current.ts - previous.ts) / 1000;
  return { rx: (current.rx - previous.rx) / seconds, tx: (current.tx - previous.tx) / seconds };
}

export function appendStats(
  history: readonly StatsPoint[],
  stats: DaemonServerStats,
  now: number,
): StatsPoint[] {
  const cutoff = now - STATS_HISTORY_MS;
  return [
    ...history.filter((point) => point.ts > cutoff),
    { ts: now, cpu: stats.cpu, memoryBytes: stats.memoryBytes },
  ];
}

/**
 * Verbindung des Browsers zur Konsole eines Servers: holt Tokens beim Panel, verbindet sich direkt mit dem
 * Daemon, erneuert das Token vor Ablauf und verbindet sich nach Abbrüchen mit wachsender Wartezeit neu.
 */
export class ConsoleSocket {
  private readonly options: Required<Omit<ConsoleSocketOptions, "diagnose">> &
    Pick<ConsoleSocketOptions, "diagnose">;
  private readonly handlers: ConsoleSocketHandlers;
  private socket: SocketLike | null = null;
  private timer: unknown = null;
  private stopped = false;
  /** Zählt Verbindungsversuche, damit verspätete Antworten älterer Versuche ignoriert werden. */
  private generation = 0;
  private snapshot: SocketSnapshot = INITIAL_SNAPSHOT;
  private lastCounters: { ts: number; rx: number; tx: number } | null = null;
  /** Adresse des letzten Versuchs, für die Diagnose */
  private lastUrl: string | null = null;
  private diagnosing = false;

  constructor(options: ConsoleSocketOptions, handlers: ConsoleSocketHandlers) {
    this.options = {
      now: Date.now,
      schedule: (callback, ms) => setTimeout(callback, ms),
      cancel: (handle) => {
        clearTimeout(handle as ReturnType<typeof setTimeout>);
      },
      ...options,
    };
    this.handlers = handlers;
  }

  get current(): SocketSnapshot {
    return this.snapshot;
  }

  start(): void {
    this.stopped = false;
    void this.connect();
  }

  stop(): void {
    this.stopped = true;
    this.generation++;
    this.clearTimer();
    const socket = this.socket;
    this.socket = null;
    if (socket) {
      socket.onclose = null;
      socket.close(1000, "Seite verlassen");
    }
  }

  /** Schickt einen Konsolenbefehl; false, wenn keine Verbindung besteht. */
  send(command: string): boolean {
    const socket = this.socket;
    if (!socket || socket.readyState !== OPEN || this.snapshot.connection !== "open") {
      return false;
    }
    socket.send(JSON.stringify({ type: "command", command }));
    return true;
  }

  private update(patch: Partial<SocketSnapshot>): void {
    this.snapshot = { ...this.snapshot, ...patch };
    this.handlers.onSnapshot(this.snapshot);
  }

  private clearTimer(): void {
    if (this.timer !== null) {
      this.options.cancel(this.timer);
      this.timer = null;
    }
  }

  private retry(immediately: boolean): void {
    if (this.stopped) {
      return;
    }
    this.clearTimer();
    const attempts = this.snapshot.attempts;
    this.update({ connection: "reconnecting", attempts: attempts + 1 });
    if (attempts + 1 >= DIAGNOSE_AFTER_ATTEMPTS) {
      void this.runDiagnosis();
    }
    this.timer = this.options.schedule(
      () => {
        this.timer = null;
        void this.connect();
      },
      immediately && attempts === 0 ? 0 : reconnectDelay(attempts),
    );
  }

  /** Einmal pro Störung: Ursache suchen, solange noch keine bekannt ist. */
  private async runDiagnosis(): Promise<void> {
    const url = this.lastUrl;
    if (!this.options.diagnose || !url || this.diagnosing || this.snapshot.diagnosis) {
      return;
    }
    this.diagnosing = true;
    try {
      const diagnosis = await this.options.diagnose(url);
      if (!this.stopped && this.snapshot.connection === "reconnecting") {
        this.update({ diagnosis });
      }
    } catch {
      // Ohne Diagnose bleibt die allgemeine Meldung
    } finally {
      this.diagnosing = false;
    }
  }

  private finish(reason: ClosedReason): void {
    this.stopped = true;
    this.clearTimer();
    this.lastCounters = null;
    this.update({ connection: "closed", closedReason: reason, stats: null, rates: null });
  }

  private async connect(): Promise<void> {
    const generation = ++this.generation;
    const result = await this.options.fetchTicket();
    if (this.stopped || generation !== this.generation) {
      return;
    }
    if (!result.ok) {
      if (result.retry || result.reason === "unavailable") {
        this.retry(false);
      } else {
        this.finish(result.reason);
      }
      return;
    }
    let socket: SocketLike;
    this.lastUrl = result.ticket.url;
    try {
      socket = this.options.createSocket(result.ticket.url);
    } catch {
      // z. B. ws:// von einer https-Seite: der Browser verweigert die Verbindung sofort.
      this.retry(false);
      return;
    }
    this.socket = socket;
    const token = result.ticket.token;
    socket.onopen = () => {
      socket.send(JSON.stringify({ type: "auth", token }));
    };
    socket.onmessage = (event) => {
      if (this.socket === socket) {
        this.handleMessage(event.data);
      }
    };
    socket.onerror = () => {
      // onclose folgt und entscheidet über den nächsten Versuch
    };
    socket.onclose = (event) => {
      if (this.socket !== socket) {
        return;
      }
      this.socket = null;
      const action = closeAction(event.code);
      if ("final" in action) {
        this.finish(action.final);
      } else {
        this.retry(action.reconnect === "now");
      }
    };
  }

  private handleMessage(data: unknown): void {
    if (typeof data !== "string") {
      return;
    }
    let parsed: WsServerMessage;
    try {
      const result = wsServerMessageSchema.safeParse(JSON.parse(data));
      if (!result.success) {
        return;
      }
      parsed = result.data;
    } catch {
      return;
    }
    const now = this.options.now();
    switch (parsed.type) {
      case "ready":
        this.lastCounters = parsed.stats
          ? { ts: now, rx: parsed.stats.netRxBytes, tx: parsed.stats.netTxBytes }
          : null;
        this.update({
          rates: null,
          connection: "open",
          closedReason: null,
          attempts: 0,
          permissions: parsed.permissions,
          status: parsed.status,
          stats: parsed.stats,
          history: parsed.stats ? appendStats([], parsed.stats, now) : [],
          error: null,
          diagnosis: null,
        });
        this.handlers.onHistory(parsed.status.installing ? (parsed.install ?? []) : [], parsed.console ?? []);
        return;
      case "console":
      case "install":
        this.handlers.onLines(parsed.type, parsed.lines);
        return;
      case "status": {
        const running = parsed.status.state !== "offline";
        if (!running) {
          this.lastCounters = null;
        }
        this.update({
          status: parsed.status,
          ...(running ? {} : { stats: null, history: [], rates: null }),
        });
        return;
      }
      case "stats": {
        const counters = { ts: now, rx: parsed.stats.netRxBytes, tx: parsed.stats.netTxBytes };
        const rates = counterRates(this.lastCounters, counters);
        this.lastCounters = counters;
        this.update({
          stats: parsed.stats,
          history: appendStats(this.snapshot.history, parsed.stats, now),
          // Bei zurückgesprungenen Zählern die letzte Rate behalten statt kurz 0 zu zeigen
          rates: rates ?? this.snapshot.rates,
        });
        return;
      }
      case "auth_ok":
        this.update({ permissions: parsed.permissions });
        return;
      case "token_expiring":
        void this.renew();
        return;
      case "error":
        this.update({ error: { code: parsed.code, message: parsed.message, at: now } });
        return;
    }
  }

  /** Holt vor Ablauf ein neues Token und schickt es über die bestehende Verbindung. */
  private async renew(): Promise<void> {
    const socket = this.socket;
    const result = await this.options.fetchTicket();
    if (!result.ok || this.socket !== socket || !socket || socket.readyState !== OPEN) {
      // Ohne neues Token beendet der Daemon die Verbindung mit 4002; danach wird neu verbunden.
      return;
    }
    socket.send(JSON.stringify({ type: "auth", token: result.ticket.token }));
  }
}

/** Holt ein Ticket beim Panel und ordnet Fehler ein. */
export async function requestTicket(shortId: string): Promise<TicketResult> {
  let response: Response;
  try {
    response = await fetch(`/api/servers/${shortId}/websocket`, { method: "POST", cache: "no-store" });
  } catch {
    return { ok: false, reason: "unavailable", retry: true };
  }
  if (response.ok) {
    return { ok: true, ticket: (await response.json()) as ConsoleTicket };
  }
  switch (response.status) {
    case 401:
      return { ok: false, reason: "signed_out", retry: false };
    case 404:
      return { ok: false, reason: "not_found", retry: false };
    case 409: {
      const body = (await response.json().catch(() => null)) as { error?: unknown } | null;
      return { ok: false, reason: body?.error === "importing" ? "importing" : "suspended", retry: false };
    }
    default:
      return { ok: false, reason: "unavailable", retry: true };
  }
}
