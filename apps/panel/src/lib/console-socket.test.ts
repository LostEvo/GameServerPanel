import { describe, expect, it } from "vitest";
import type { DaemonServerState, DaemonServerStats } from "@gsp/shared";
import {
  appendStats,
  closeAction,
  ConsoleSocket,
  counterRates,
  reconnectDelay,
  DIAGNOSE_AFTER_ATTEMPTS,
  type ConsoleSocketOptions,
  type SocketLike,
  type SocketSnapshot,
  type TicketResult,
} from "./console-socket";

const status = (state: DaemonServerState["state"], installing = false): DaemonServerState => ({
  uuid: "9f1c2b7e-4d3a-4f5b-8c6d-1e2f3a4b5c6d",
  state,
  installing,
  restoring: false,
  transferring: false,
  suspended: false,
  diskBytes: 0,
  crashes: 0,
  exitCode: null,
  lastError: null,
});

const stats: DaemonServerStats = {
  cpu: 42,
  memoryBytes: 512,
  memoryLimitBytes: 1024,
  netRxBytes: 0,
  netTxBytes: 0,
  diskBytes: 0,
  uptimeSeconds: 10,
};

class FakeSocket implements SocketLike {
  readyState = 0;
  onopen: SocketLike["onopen"] = null;
  onmessage: SocketLike["onmessage"] = null;
  onclose: SocketLike["onclose"] = null;
  onerror: SocketLike["onerror"] = null;
  sent: unknown[] = [];
  closed: number | null = null;

  constructor(readonly url: string) {}

  send(data: string) {
    this.sent.push(JSON.parse(data));
  }

  close(code = 1000) {
    this.closed = code;
    this.readyState = 3;
  }

  open() {
    this.readyState = 1;
    this.onopen?.({});
  }

  receive(message: unknown) {
    this.onmessage?.({ data: JSON.stringify(message) });
  }

  drop(code: number) {
    this.readyState = 3;
    this.onclose?.({ code, reason: "" });
  }
}

const ready = (state = status("running"), extra: Record<string, unknown> = {}) => ({
  type: "ready",
  permissions: ["control.console.read", "control.console.write"],
  expiresAt: "2026-12-06T12:10:00Z",
  status: state,
  stats,
  console: ["a", "b"],
  install: ["i1"],
  ...extra,
});

function setup(tickets: TicketResult[] = [], diagnose?: ConsoleSocketOptions["diagnose"]) {
  const sockets: FakeSocket[] = [];
  const timers: { callback: () => void; ms: number }[] = [];
  const snapshots: SocketSnapshot[] = [];
  const events: string[] = [];
  let ticketCount = 0;
  let now = 1_000_000;
  const client = new ConsoleSocket(
    {
      fetchTicket: () => {
        ticketCount++;
        const next = tickets.shift() ?? {
          ok: true as const,
          ticket: {
            token: `t${ticketCount}`,
            url: "wss://node/api/servers/x/ws",
            expiresAt: "2026-12-06T12:10:00Z",
            permissions: [],
          },
        };
        return Promise.resolve(next);
      },
      createSocket: (url) => {
        const socket = new FakeSocket(url);
        sockets.push(socket);
        return socket;
      },
      now: () => now,
      schedule: (callback, ms) => {
        timers.push({ callback, ms });
        return timers.length;
      },
      cancel: () => undefined,
      ...(diagnose ? { diagnose } : {}),
    },
    {
      onHistory: (install, console) => events.push(`history:${install.join(",")}|${console.join(",")}`),
      onLines: (kind, lines) => events.push(`${kind}:${lines.join(",")}`),
      onSnapshot: (snapshot) => snapshots.push(snapshot),
    },
  );
  const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
  return {
    client,
    sockets,
    timers,
    snapshots,
    events,
    flush,
    advance: (ms: number) => {
      now += ms;
    },
    tickets: () => ticketCount,
  };
}

describe("ConsoleSocket", () => {
  it("meldet sich an, übernimmt Verlauf, Zeilen, Status und Live-Werte", async () => {
    const t = setup();
    t.client.start();
    await t.flush();
    const socket = t.sockets[0];
    if (!socket) throw new Error("keine Verbindung");
    socket.open();
    expect(socket.sent).toEqual([{ type: "auth", token: "t1" }]);
    socket.receive(ready());
    expect(t.client.current).toMatchObject({ connection: "open", attempts: 0, stats });
    expect(t.client.current.history).toHaveLength(1);
    expect(t.events).toEqual(["history:|a,b"]);

    socket.receive({ type: "console", lines: ["c"] });
    t.advance(30_000);
    socket.receive({ type: "stats", stats: { ...stats, cpu: 80, netRxBytes: 3000, netTxBytes: 300 } });
    expect(t.client.current.rates).toEqual({ rx: 100, tx: 10 });
    t.advance(40_000);
    socket.receive({ type: "stats", stats: { ...stats, cpu: 90 } });
    // Werte älter als eine Minute fallen heraus
    expect(t.client.current.history.map((point) => point.cpu)).toEqual([80, 90]);
    socket.receive({ type: "status", status: status("offline") });
    expect(t.client.current).toMatchObject({ stats: null, history: [] });
    expect(t.client.current.status?.state).toBe("offline");
    expect(t.events).toContain("console:c");

    expect(t.client.send("say hi")).toBe(true);
    expect(socket.sent.at(-1)).toEqual({ type: "command", command: "say hi" });
    socket.receive({ type: "error", code: "rate_limited", message: "Zu viele" });
    expect(t.client.current.error).toMatchObject({ code: "rate_limited" });
    // Unbekannte oder kaputte Nachrichten werden ignoriert
    socket.onmessage?.({ data: "{kaputt" });
    socket.receive({ type: "unbekannt" });
    expect(t.client.current.connection).toBe("open");
  });

  it("zeigt während der Installation deren Verlauf", async () => {
    const t = setup();
    t.client.start();
    await t.flush();
    t.sockets[0]?.open();
    t.sockets[0]?.receive(ready(status("offline", true), { stats: null }));
    expect(t.events).toEqual(["history:i1|a,b"]);
    t.sockets[0]?.receive({ type: "install", lines: ["i2"] });
    expect(t.events.at(-1)).toBe("install:i2");
  });

  it("erneuert das Token vor Ablauf über die bestehende Verbindung", async () => {
    const t = setup();
    t.client.start();
    await t.flush();
    const socket = t.sockets[0];
    socket?.open();
    socket?.receive(ready());
    socket?.receive({ type: "token_expiring", expiresAt: "2026-12-06T12:10:00Z" });
    await t.flush();
    expect(socket?.sent.at(-1)).toEqual({ type: "auth", token: "t2" });
    expect(t.sockets).toHaveLength(1);
  });

  it("verbindet sich nach Abbrüchen mit wachsender Wartezeit neu", async () => {
    const t = setup();
    t.client.start();
    await t.flush();
    t.sockets[0]?.drop(1006);
    expect(t.client.current).toMatchObject({ connection: "reconnecting", attempts: 1 });
    expect(t.timers.at(-1)?.ms).toBe(1000);
    t.timers.at(-1)?.callback();
    await t.flush();
    t.sockets[1]?.drop(1006);
    expect(t.timers.at(-1)?.ms).toBe(2000);
    t.timers.at(-1)?.callback();
    await t.flush();
    t.sockets[2]?.open();
    t.sockets[2]?.receive(ready());
    expect(t.client.current.attempts).toBe(0);
    // Abgelaufenes Token: sofort mit neuem Token
    t.sockets[2]?.drop(4002);
    expect(t.timers.at(-1)?.ms).toBe(0);
  });

  it("sucht nach mehreren gescheiterten Versuchen einmal die Ursache und vergisst sie nach Erfolg", async () => {
    const calls: string[] = [];
    const t = setup([], (url) => {
      calls.push(url);
      return Promise.resolve({ kind: "origin", base: "https://node", origin: "https://panel", status: null });
    });
    t.client.start();
    for (let attempt = 0; attempt < DIAGNOSE_AFTER_ATTEMPTS + 1; attempt++) {
      await t.flush();
      t.sockets.at(-1)?.drop(1006);
      await t.flush();
      if (attempt < DIAGNOSE_AFTER_ATTEMPTS - 1) {
        expect(t.client.current.diagnosis).toBeNull();
      }
      t.timers.at(-1)?.callback();
    }
    await t.flush();
    expect(calls).toEqual(["wss://node/api/servers/x/ws"]);
    expect(t.client.current.diagnosis).toMatchObject({ kind: "origin" });

    t.sockets.at(-1)?.open();
    t.sockets.at(-1)?.receive(ready());
    expect(t.client.current.connection).toBe("open");
    expect(t.client.current.diagnosis).toBeNull();
  });

  it("beendet sich bei gelöschtem oder gesperrtem Server und fehlendem Zugriff", async () => {
    for (const [code, reason] of [
      [4004, "deleted"],
      [4005, "suspended"],
    ] as const) {
      const t = setup();
      t.client.start();
      await t.flush();
      t.sockets[0]?.open();
      t.sockets[0]?.receive(ready());
      t.sockets[0]?.drop(code);
      expect(t.client.current).toMatchObject({ connection: "closed", closedReason: reason });
      expect(t.timers).toHaveLength(0);
    }
    const denied = setup([{ ok: false, reason: "not_found", retry: false }]);
    denied.client.start();
    await denied.flush();
    expect(denied.client.current).toMatchObject({ connection: "closed", closedReason: "not_found" });
    const flaky = setup([{ ok: false, reason: "unavailable", retry: true }]);
    flaky.client.start();
    await flaky.flush();
    expect(flaky.client.current.connection).toBe("reconnecting");
  });

  it("schickt ohne Verbindung keine Befehle und ignoriert alte Verbindungen nach stop", async () => {
    const t = setup();
    expect(t.client.send("list")).toBe(false);
    t.client.start();
    await t.flush();
    const socket = t.sockets[0];
    t.client.stop();
    expect(socket?.closed).toBe(1000);
    socket?.receive(ready());
    expect(t.client.current.connection).toBe("connecting");
  });
});

describe("Hilfsfunktionen", () => {
  it("ordnet Close-Codes ein", () => {
    expect(closeAction(4004)).toEqual({ final: "deleted" });
    expect(closeAction(4003)).toEqual({ reconnect: "now" });
    expect(closeAction(4008)).toEqual({ reconnect: "now" });
    expect(closeAction(1001)).toEqual({ reconnect: "later" });
    expect(closeAction(4001)).toEqual({ reconnect: "later" });
  });

  it("begrenzt die Wartezeit", () => {
    expect(reconnectDelay(0)).toBe(1000);
    expect(reconnectDelay(99)).toBe(30_000);
  });

  it("berechnet Raten aus Zählerständen", () => {
    expect(counterRates(null, { ts: 1000, rx: 1, tx: 1 })).toBeNull();
    expect(counterRates({ ts: 0, rx: 0, tx: 0 }, { ts: 2000, rx: 2000, tx: 500 })).toEqual({
      rx: 1000,
      tx: 250,
    });
    expect(counterRates({ ts: 0, rx: 5000, tx: 0 }, { ts: 1000, rx: 10, tx: 0 })).toBeNull();
  });

  it("hält eine Minute Live-Werte", () => {
    const history = appendStats([{ ts: 0, cpu: 1, memoryBytes: 1 }], stats, 60_001);
    expect(history).toEqual([{ ts: 60_001, cpu: 42, memoryBytes: 512 }]);
  });
});
