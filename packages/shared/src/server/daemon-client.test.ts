import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  DaemonError,
  daemonBaseUrl,
  fetchDaemonMetrics,
  fetchDaemonSystem,
  type DaemonTarget,
} from "./daemon-client";

const system = {
  version: "0.1.0",
  apiVersion: 1,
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

describe("Daemon-Client", () => {
  let server: Server;
  let target: DaemonTarget;
  const requests: { url: string; auth: string | undefined }[] = [];

  beforeAll(async () => {
    server = createServer((request, response) => {
      requests.push({ url: request.url ?? "", auth: request.headers.authorization });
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
      } else {
        response.writeHead(404).end();
      }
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

  it("meldet nicht erreichbare Daemons", async () => {
    await expect(fetchDaemonSystem({ ...target, daemonPort: 1 }, { timeoutMs: 2000 })).rejects.toMatchObject({
      kind: "unreachable",
    });
  });
});
