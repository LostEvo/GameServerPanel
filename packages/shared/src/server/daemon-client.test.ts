import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DAEMON_API_VERSION, DAEMON_API_VERSION_HEADER } from "../daemon/protocol";
import { z } from "zod";
import {
  DaemonError,
  daemonBaseUrl,
  daemonGet,
  downloadDaemonLog,
  fetchDaemonLog,
  fetchDaemonMetrics,
  revokeDaemonTokens,
  fetchDaemonSystem,
  listDaemonFiles,
  powerDaemonServer,
  putDaemonServer,
  readDaemonFile,
  writeDaemonFile,
  deleteDaemonFiles,
  cancelDaemonFileJob,
  type DaemonTarget,
} from "./daemon-client";

const system = {
  version: "0.1.0",
  apiVersion: DAEMON_API_VERSION,
  os: "Ubuntu 24.04",
  kernel: "6.8.0",
  architecture: "amd64",
  cpuModel: "Intel Core i7-6700",
  cpuThreads: 8,
  memoryTotal: 68_719_476_736,
  diskTotal: 536_870_912_000,
  uptimeSeconds: 3600,
  docker: { version: "27.3.1", running: true, containersRunning: 4, containersTotal: 4 },
};

const fileEntry = {
  name: "server.cfg",
  type: "file",
  symlink: false,
  size: 14,
  mode: "-rw-r-----",
  permissions: "640",
  modifiedAt: "2026-12-05T12:00:00Z",
  denied: false,
};

describe("Daemon-Client", () => {
  let server: Server;
  let target: DaemonTarget;
  const requests: { url: string; auth: string | undefined; method: string; body: string }[] = [];

  beforeAll(async () => {
    server = createServer((request, response) => {
      let body = "";
      request.on("data", (chunk: Buffer) => {
        body += chunk.toString();
      });
      request.on("end", () => {
        requests.push({
          url: request.url ?? "",
          auth: request.headers.authorization,
          method: request.method ?? "",
          body,
        });
        handle();
      });
      const handle = () => {
        // Wie der echte Daemon: jede Antwort trägt die API-Version; "/old/…" spielt einen Daemon vor Version 2
        if (request.url?.startsWith("/old/")) {
          request.url = request.url.slice(4);
        } else {
          response.setHeader(DAEMON_API_VERSION_HEADER, String(DAEMON_API_VERSION));
        }
        if (request.url === "/api/newer") {
          response.setHeader(DAEMON_API_VERSION_HEADER, String(DAEMON_API_VERSION + 1));
          response.writeHead(200, { "content-type": "application/json" }).end("{}");
          return;
        }
        if (request.headers.authorization !== "Bearer abc.secret") {
          response.writeHead(401).end();
          return;
        }
        if (request.url === "/api/system") {
          response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(system));
        } else if (request.url?.startsWith("/api/metrics")) {
          response
            .writeHead(200, { "content-type": "application/json" })
            .end(JSON.stringify({ intervalSeconds: 60, samples: [{ ...system, cpu: 500 }] }));
        } else if (request.url === "/api/servers/u1/power") {
          response
            .writeHead(409, { "content-type": "application/json" })
            .end(JSON.stringify({ error: "server_installing", message: "Der Server wird installiert." }));
        } else if (request.url === "/api/servers/u1/ws/revoke") {
          response.writeHead(204).end();
        } else if (request.url?.startsWith("/api/servers/u1/logs/2026-12-05/download")) {
          response.writeHead(200, { "content-type": "text/plain" }).end("12:00:00 Hallo\n");
        } else if (request.url?.startsWith("/api/servers/u1/logs/2026-12-05")) {
          response.writeHead(200, { "content-type": "application/json" }).end(
            JSON.stringify({
              date: "2026-12-05",
              lines: ["12:00:00 [GSP] x"],
              matches: 1,
              truncated: false,
            }),
          );
        } else if (request.url === "/api/servers/u1/files/list?path=config") {
          response
            .writeHead(200, { "content-type": "application/json" })
            .end(JSON.stringify({ path: "/config", entries: [fileEntry], truncated: false }));
        } else if (request.url === "/api/servers/u1/files/contents?path=config%2Fserver.cfg") {
          response
            .writeHead(200, {
              "content-type": "text/plain",
              "x-file-permissions": "640",
              "x-file-modified": "2026-12-05T12:00:00Z",
            })
            .end("hostname Test\n");
        } else if (request.url === "/api/servers/u1/files/write?path=config%2Fserver.cfg") {
          response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(fileEntry));
        } else if (request.url === "/api/servers/u1/files/delete") {
          response
            .writeHead(403, { "content-type": "application/json" })
            .end(JSON.stringify({ error: "file_denied", message: "Gesperrt." }));
        } else if (request.url === "/api/servers/u2" && request.method === "PUT") {
          response
            .writeHead(200, { "content-type": "application/json" })
            .end(JSON.stringify({ uuid: "kaputt" }));
        } else {
          response.writeHead(404).end();
        }
      };
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;
    target = { scheme: "http", fqdn: "127.0.0.1", daemonPort: port, tokenId: "abc", token: "secret" };
  });

  afterAll(() => {
    server.close();
  });

  it("baut die Adresse, auch für IPv6", () => {
    expect(daemonBaseUrl({ scheme: "https", fqdn: "node1.lostevo.de", daemonPort: 8443 })).toBe(
      "https://node1.lostevo.de:8443",
    );
    expect(daemonBaseUrl({ scheme: "http", fqdn: "::1", daemonPort: 8443 })).toBe("http://[::1]:8443");
  });

  it("liest Systeminfos mit Token", async () => {
    await expect(fetchDaemonSystem(target)).resolves.toEqual(system);
    expect(requests.at(-1)?.auth).toBe("Bearer abc.secret");
  });

  it("meldet falschen Token", async () => {
    await expect(fetchDaemonSystem({ ...target, token: "falsch" })).rejects.toMatchObject({
      kind: "unauthorized",
    });
  });

  it("verwirft ungültige Antworten", async () => {
    const error = await fetchDaemonMetrics(target, new Date(0)).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(DaemonError);
    expect(error).toMatchObject({ kind: "invalid_response" });
    expect(requests.at(-1)?.url).toBe("/api/metrics?since=1970-01-01T00%3A00%3A00.000Z");
  });

  it("erkennt einen veralteten Daemon an ungültigen Antworten und unbekannten Endpunkten", async () => {
    // Unter "/old/…" antwortet der Test-Daemon ohne Versions-Header wie ein Daemon vor API-Version 2
    const old = target;
    const viaOld = (path: string) => daemonGet(old, `/old${path}`, z.object({ samples: z.array(z.never()) }));
    await expect(viaOld("/api/metrics")).rejects.toMatchObject({ kind: "daemon_outdated" });
    await expect(viaOld("/api/servers/u1/backups")).rejects.toMatchObject({ kind: "daemon_outdated" });
    // Gültige Antworten eines alten Daemons gehen weiterhin durch
    await expect(daemonGet(old, "/old/api/system", z.object({ version: z.string() }))).resolves.toMatchObject(
      {
        version: "0.1.0",
      },
    );
    // Daemon neuer als das Panel
    await expect(daemonGet(target, "/api/newer", z.object({ a: z.string() }))).rejects.toMatchObject({
      kind: "panel_outdated",
    });
    // Bei passender Version bleibt es bei den üblichen Fehlern
    await expect(daemonGet(target, "/api/gibt-es-nicht", z.object({}))).rejects.toMatchObject({
      kind: "http",
      status: 404,
    });
  });

  it("meldet nicht erreichbare Daemons", async () => {
    await expect(fetchDaemonSystem({ ...target, daemonPort: 1 }, { timeoutMs: 2000 })).rejects.toMatchObject({
      kind: "unreachable",
    });
  });

  it("liefert Fehlercode und Meldung des Daemons", async () => {
    const error = await powerDaemonServer(target, "u1", "start").catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(DaemonError);
    expect(error).toMatchObject({
      kind: "http",
      status: 409,
      code: "server_installing",
      message: "Der Server wird installiert.",
    });
    const sent = requests.find((entry) => entry.url === "/api/servers/u1/power");
    expect(sent).toMatchObject({ method: "POST", body: JSON.stringify({ action: "start" }) });
  });

  it("prüft Antworten auf Schreibanfragen", async () => {
    const config = { uuid: "u2" } as unknown as Parameters<typeof putDaemonServer>[1];
    await expect(putDaemonServer(target, config)).rejects.toMatchObject({ kind: "invalid_response" });
  });

  it("sperrt Konsolen-Tokens", async () => {
    await revokeDaemonTokens(target, "u1", ["user1"]);
    expect(requests.at(-1)).toMatchObject({ method: "POST", body: JSON.stringify({ users: ["user1"] }) });
  });

  it("liest und lädt Konsolen-Logs", async () => {
    const page = await fetchDaemonLog(target, "u1", "2026-12-05", {
      text: "a b",
      systemOnly: true,
      limit: 10,
    });
    expect(page.matches).toBe(1);
    expect(requests.at(-1)?.url).toBe("/api/servers/u1/logs/2026-12-05?q=a+b&system=1&limit=10");
    const download = await downloadDaemonLog(target, "u1", "2026-12-05");
    await expect(download.text()).resolves.toBe("12:00:00 Hallo\n");
    await expect(fetchDaemonLog(target, "u1", "../../etc")).rejects.toMatchObject({ code: "log_not_found" });
  });

  it("liest und schreibt Dateien", async () => {
    const listing = await listDaemonFiles(target, "u1", "config");
    expect(listing.entries[0]?.name).toBe("server.cfg");
    await expect(readDaemonFile(target, "u1", "config/server.cfg")).resolves.toEqual({
      content: "hostname Test\n",
      permissions: "640",
      modifiedAt: "2026-12-05T12:00:00Z",
    });
    await writeDaemonFile(target, "u1", "config/server.cfg", "hostname Neu\n");
    expect(requests.at(-1)).toMatchObject({ method: "POST", body: "hostname Neu\n" });
  });

  it("unterscheidet gesperrte Dateien von falschem Token", async () => {
    await expect(deleteDaemonFiles(target, "u1", ["secret.key"])).rejects.toMatchObject({
      kind: "http",
      status: 403,
      code: "file_denied",
    });
    await expect(cancelDaemonFileJob(target, "u1", "../x")).rejects.toMatchObject({ code: "job_not_found" });
  });
});
