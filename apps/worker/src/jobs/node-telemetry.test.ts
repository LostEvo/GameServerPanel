import { randomBytes, randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDatabaseClient, type DatabaseClient } from "@gsp/db";
import { encryptSecret } from "@gsp/shared/server";
import { compactNodeMetrics, compactServerMetrics, MINUTE_RETENTION_MS } from "./metrics-compaction";
import { pollNodeTelemetry } from "./node-telemetry";

const databaseUrl = process.env.DATABASE_URL;
const MINUTE = 60_000;

/** Integrationstest: echter HTTP-Server als Daemon-Attrappe, echte MariaDB. */
describe.runIf(Boolean(databaseUrl))("Node-Telemetrie", () => {
  let db: DatabaseClient;
  let daemon: Server;
  let nodeId: string;
  let offlineNodeId: string;
  let locationId: string;
  const appKey = randomBytes(32);
  const marker = randomUUID().slice(0, 8);
  const now = new Date(Math.floor(Date.now() / MINUTE) * MINUTE);
  const sinceSeen: string[] = [];
  const serverSinceSeen: string[] = [];
  const serverUuid = randomUUID();
  let serverId: string;
  let ownerId: string;
  let nestId: string;

  function serverSample(minutesAgo: number) {
    return {
      ts: new Date(now.getTime() - minutesAgo * MINUTE).toISOString(),
      cpu: 150,
      memUsed: 512 * 1024 ** 2,
      diskUsed: 2 * 1024 ** 3,
      netRx: 4096,
      netTx: 1024,
    };
  }

  function sample(minutesAgo: number) {
    return {
      ts: new Date(now.getTime() - minutesAgo * MINUTE).toISOString(),
      cpu: 12.5,
      memUsed: 8 * 1024 ** 3,
      memTotal: 64 * 1024 ** 3,
      diskUsed: 100 * 1024 ** 3,
      diskTotal: 500 * 1024 ** 3,
      netRx: 6_000_000,
      netTx: 1_200_000,
    };
  }

  beforeAll(async () => {
    db = createDatabaseClient({ url: databaseUrl ?? "", connectionLimit: 3 });
    daemon = createServer((request, response) => {
      if (request.headers.authorization !== `Bearer tid${marker}.geheim`) {
        response.writeHead(401).end();
        return;
      }
      const url = new URL(request.url ?? "/", "http://daemon");
      response.setHeader("content-type", "application/json");
      if (url.pathname === "/api/system") {
        response.end(
          JSON.stringify({
            version: "0.1.0-test",
            apiVersion: 2,
            os: "Ubuntu 24.04",
            kernel: "6.8.0",
            architecture: "amd64",
            cpuModel: "Test-CPU",
            cpuThreads: 8,
            memoryTotal: 64 * 1024 ** 3,
            diskTotal: 500 * 1024 ** 3,
            uptimeSeconds: 100,
            docker: { version: "27.0.0", running: true, containersRunning: 0, containersTotal: 0 },
          }),
        );
      } else if (url.pathname === "/api/metrics") {
        const since = url.searchParams.get("since") ?? "";
        sinceSeen.push(since);
        const samples = [3, 2, 1].map(sample).filter((entry) => entry.ts > since);
        response.end(JSON.stringify({ intervalSeconds: 60, samples }));
      } else if (url.pathname === "/api/metrics/servers") {
        const since = url.searchParams.get("since") ?? "";
        serverSinceSeen.push(since);
        response.end(
          JSON.stringify({
            intervalSeconds: 60,
            servers: {
              [serverUuid]: [2, 1].map(serverSample).filter((entry) => entry.ts > since),
              // Server, den das Panel nicht kennt: wird ignoriert
              [randomUUID()]: [serverSample(1)],
            },
          }),
        );
      } else {
        response.writeHead(404).end();
      }
    });
    await new Promise<void>((resolve) => daemon.listen(0, "127.0.0.1", resolve));
    const { port } = daemon.address() as AddressInfo;

    const location = await db.location.create({ data: { short: `tl-${marker}` } });
    locationId = location.id;
    const common = {
      locationId,
      scheme: "http" as const,
      fqdn: "127.0.0.1",
      memory: 1024,
      disk: 1024,
    };
    const node = await db.node.create({
      data: {
        ...common,
        uuid: randomUUID(),
        name: `online-${marker}`,
        daemonPort: port,
        tokenId: `tid${marker}`,
        token: encryptSecret("geheim", appKey),
      },
    });
    nodeId = node.id;
    const offline = await db.node.create({
      data: {
        ...common,
        uuid: randomUUID(),
        name: `offline-${marker}`,
        daemonPort: 1,
        tokenId: `off${marker}`,
        token: encryptSecret("geheim", appKey),
      },
    });
    offlineNodeId = offline.id;

    const owner = await db.user.create({
      data: { email: `tl-${marker}@example.test`, username: `tl${marker}` },
    });
    ownerId = owner.id;
    const nest = await db.nest.create({
      data: { uuid: randomUUID(), name: `tl-${marker}`, author: "test@example.test" },
    });
    nestId = nest.id;
    const egg = await db.egg.create({
      data: {
        uuid: randomUUID(),
        nestId,
        name: "Test",
        author: "test@example.test",
        features: [],
        dockerImages: {},
        fileDenylist: [],
        startup: "./start",
        stopCommand: "stop",
        configFiles: {},
        startupDetection: [],
        configLogs: {},
        installScript: "",
        installContainer: "alpine:3",
      },
    });
    const allocation = await db.allocation.create({ data: { nodeId, ip: "127.0.0.1", port: 25565 } });
    const server = await db.server.create({
      data: {
        uuid: serverUuid,
        shortId: serverUuid.slice(0, 8),
        name: "Telemetrie",
        ownerId,
        nodeId,
        eggId: egg.id,
        allocationId: allocation.id,
        image: "alpine:3",
        startup: "./start",
        memory: 1024,
        disk: 1024,
        cpu: 100,
      },
    });
    serverId = server.id;
  });

  afterAll(async () => {
    daemon.close();
    await db.server.deleteMany({ where: { id: serverId } });
    await db.egg.deleteMany({ where: { nestId } });
    await db.nest.deleteMany({ where: { id: nestId } });
    await db.user.deleteMany({ where: { id: ownerId } });
    await db.node.deleteMany({ where: { locationId } });
    await db.location.delete({ where: { id: locationId } });
    await db.$disconnect();
  });

  it("speichert neue Minutenwerte und das Lebenszeichen", async () => {
    const result = await pollNodeTelemetry(db, appKey, now, { timeoutMs: 2000 });
    const own = result.results.filter((entry) => entry.nodeId === nodeId || entry.nodeId === offlineNodeId);
    expect(own.find((entry) => entry.nodeId === nodeId)).toMatchObject({
      ok: true,
      samples: 3,
      serverSamples: 2,
    });
    expect(own.find((entry) => entry.nodeId === offlineNodeId)).toMatchObject({ ok: false });

    const node = await db.node.findUniqueOrThrow({ where: { id: nodeId } });
    expect(node.daemonVersion).toBe("0.1.0-test");
    expect(node.daemonApiVersion).toBe(2);
    expect(node.lastSeenAt?.getTime()).toBe(now.getTime());
    expect(await db.nodeMetric.count({ where: { nodeId, resolution: "MINUTE" } })).toBe(3);
    const offline = await db.node.findUniqueOrThrow({ where: { id: offlineNodeId } });
    expect(offline.lastSeenAt).toBeNull();

    const serverRows = await db.serverMetric.findMany({ where: { serverId }, orderBy: { ts: "asc" } });
    expect(serverRows.map((row) => row.cpu)).toEqual([150, 150]);
    expect(serverRows[1]?.memUsed).toBe(BigInt(512 * 1024 ** 2));
    expect(serverSinceSeen[0]).toBe(new Date(now.getTime() - 24 * 60 * MINUTE).toISOString());
  });

  it("fragt beim nächsten Lauf nur neuere Werte ab", async () => {
    const result = await pollNodeTelemetry(db, appKey, now, { timeoutMs: 2000 });
    expect(result.results.find((entry) => entry.nodeId === nodeId)).toMatchObject({ ok: true, samples: 0 });
    expect(sinceSeen.at(-1)).toBe(new Date(now.getTime() - MINUTE).toISOString());
    expect(await db.nodeMetric.count({ where: { nodeId } })).toBe(3);
    expect(serverSinceSeen.at(-1)).toBe(new Date(now.getTime() - MINUTE).toISOString());
    expect(await db.serverMetric.count({ where: { serverId } })).toBe(2);
  });

  it("verdichtet alte Minutenwerte zu Viertelstunden", async () => {
    const old = new Date(now.getTime() - MINUTE_RETENTION_MS - 60 * MINUTE);
    const quarterStart = Math.floor(old.getTime() / (15 * MINUTE)) * 15 * MINUTE;
    await db.nodeMetric.createMany({
      data: [0, 1, 2].map((offset) => ({
        nodeId,
        ts: new Date(quarterStart + offset * MINUTE),
        resolution: "MINUTE" as const,
        cpu: 10 + offset * 10,
        memUsed: 100n,
        memTotal: 1000n,
        diskUsed: 10n,
        diskTotal: 100n,
        netRx: 600n,
        netTx: 60n,
      })),
    });
    await compactNodeMetrics(db, now);
    const quarter = await db.nodeMetric.findFirstOrThrow({ where: { nodeId, resolution: "QUARTER" } });
    expect(quarter.ts.getTime()).toBe(quarterStart);
    expect(quarter.cpu).toBeCloseTo(20);
    expect(quarter.netRx).toBe(1800n);
    expect(await db.nodeMetric.count({ where: { nodeId, resolution: "MINUTE" } })).toBe(3);
  });

  it("verdichtet alte Minutenwerte der Server", async () => {
    const old = new Date(now.getTime() - MINUTE_RETENTION_MS - 60 * MINUTE);
    const quarterStart = Math.floor(old.getTime() / (15 * MINUTE)) * 15 * MINUTE;
    await db.serverMetric.createMany({
      data: [0, 1].map((offset) => ({
        serverId,
        ts: new Date(quarterStart + offset * MINUTE),
        resolution: "MINUTE" as const,
        cpu: 100 + offset * 100,
        memUsed: 300n,
        diskUsed: 10n,
        netRx: 500n,
        netTx: 50n,
      })),
    });
    await compactServerMetrics(db, now);
    const quarter = await db.serverMetric.findFirstOrThrow({ where: { serverId, resolution: "QUARTER" } });
    expect(quarter.ts.getTime()).toBe(quarterStart);
    expect(quarter.cpu).toBeCloseTo(150);
    expect(quarter.netRx).toBe(1000n);
    expect(await db.serverMetric.count({ where: { serverId, resolution: "MINUTE" } })).toBe(2);
  });
});
