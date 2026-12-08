import { describe, expect, it } from "vitest";
import { DAEMON_API_VERSION } from "@gsp/shared";
import { diagnoseConsoleConnection } from "./console-diagnosis";

const page = { origin: "https://panel.example.com", protocol: "https:" };
const socketUrl = "wss://node.example.com:443/api/servers/x/ws";

/** fetch-Attrappe: Antwort je Modus (cors/no-cors); Error = Netzwerkfehler */
function fakeFetch(answers: { cors?: Response | Error; noCors?: Response | Error }) {
  const calls: { url: string; mode: RequestMode | undefined }[] = [];
  const fetchImpl = ((url: string, init?: RequestInit) => {
    calls.push({ url, mode: init?.mode });
    const answer = init?.mode === "no-cors" ? answers.noCors : answers.cors;
    if (!answer || answer instanceof Error) {
      return Promise.reject(answer ?? new TypeError("Failed to fetch"));
    }
    return Promise.resolve(answer);
  }) as typeof fetch;
  return { fetchImpl, calls };
}

const health = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("Konsolen-Diagnose", () => {
  it("erkennt unverschlüsselte Nodes hinter einem HTTPS-Panel ohne Anfrage", async () => {
    const { fetchImpl, calls } = fakeFetch({});
    const result = await diagnoseConsoleConnection("ws://10.0.0.5:8443/api/servers/x/ws", {
      page,
      fetchImpl,
    });
    expect(result).toMatchObject({ kind: "mixed_content", base: "http://10.0.0.5:8443" });
    expect(calls).toHaveLength(0);
  });

  it("meldet eine nicht erreichbare Node", async () => {
    const { fetchImpl, calls } = fakeFetch({});
    const result = await diagnoseConsoleConnection(socketUrl, { page, fetchImpl });
    expect(result).toMatchObject({ kind: "unreachable", base: "https://node.example.com" });
    expect(calls.map((call) => call.url)).toEqual([
      "https://node.example.com/api/health",
      "https://node.example.com/api/health",
    ]);
  });

  it("erkennt ältere Daemons ohne CORS oder mit alter API-Version", async () => {
    const opaque = fakeFetch({ noCors: new Response(null, { status: 200 }) });
    expect(await diagnoseConsoleConnection(socketUrl, { page, fetchImpl: opaque.fetchImpl })).toMatchObject({
      kind: "daemon_outdated",
    });
    const old = fakeFetch({ cors: health({ status: "ok", apiVersion: 1, originAllowed: true }) });
    expect(await diagnoseConsoleConnection(socketUrl, { page, fetchImpl: old.fetchImpl })).toMatchObject({
      kind: "daemon_outdated",
    });
  });

  it("unterscheidet Proxy-Fehler, falsches Origin und blockierte WebSockets", async () => {
    const cases = [
      { answer: new Response("Bad Gateway", { status: 502 }), kind: "http_error", status: 502 },
      {
        answer: health({ status: "ok", apiVersion: DAEMON_API_VERSION, originAllowed: false }),
        kind: "origin",
        status: null,
      },
      {
        answer: health({ status: "ok", apiVersion: DAEMON_API_VERSION, originAllowed: true }),
        kind: "websocket",
        status: null,
      },
    ];
    for (const { answer, kind, status } of cases) {
      const { fetchImpl } = fakeFetch({ cors: answer });
      expect(await diagnoseConsoleConnection(socketUrl, { page, fetchImpl })).toEqual({
        kind,
        status,
        base: "https://node.example.com",
        origin: "https://panel.example.com",
      });
    }
  });
});
