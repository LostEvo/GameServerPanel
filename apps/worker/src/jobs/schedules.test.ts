import { randomBytes, randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createDatabaseClient, type DatabaseClient } from "@gsp/db";
import { encryptSecret } from "@gsp/shared/server";
import { claimDueSchedules, runSchedule, SCHEDULE_STALE_MS, scheduledBackupName } from "./schedules";

const databaseUrl = process.env.DATABASE_URL;

interface DaemonCall {
  method: string;
  path: string;
  body: unknown;
}

/** Integrationstest: echter HTTP-Server als Daemon-Attrappe, echte MariaDB. */
describe.runIf(Boolean(databaseUrl))("Zeitpläne", () => {
  let db: DatabaseClient;
  let daemon: Server;
  const appKey = randomBytes(32);
  const marker = randomUUID().slice(0, 8);
  const serverUuid = randomUUID();
  const calls: DaemonCall[] = [];
  let powerState = "running";
  let failCommands = false;
  let locationId: string;
  let ownerId: string;
  let nestId: string;
  let serverId: string;

  function cron(minute = "0") {
    return { cronMinute: minute, cronHour: "*", cronDayOfMonth: "*", cronMonth: "*", cronDayOfWeek: "*" };
  }

  beforeAll(async () => {
    db = createDatabaseClient({ url: databaseUrl ?? "", connectionLimit: 3 });
    daemon = createServer((request, response) => {
      if (request.headers.authorization !== `Bearer sch${marker}.geheim`) {
        response.writeHead(401).end();
        return;
      }
      const chunks: Buffer[] = [];
      request.on("data", (chunk: Buffer) => chunks.push(chunk));
      request.on("end", () => {
        const text = Buffer.concat(chunks).toString();
        const path = new URL(request.url ?? "/", "http://daemon").pathname;
        calls.push({ method: request.method ?? "", path, body: text ? (JSON.parse(text) as unknown) : null });
        response.setHeader("content-type", "application/json");
        const base = `/api/servers/${serverUuid}`;
        if (request.method === "GET" && path === base) {
          response.end(
            JSON.stringify({
              uuid: serverUuid,
              state: powerState,
              installing: false,
              restoring: false,
              suspended: false,
              diskBytes: 0,
              crashes: 0,
              exitCode: null,
              lastError: null,
              console: [],
            }),
          );
        } else if (path === `${base}/commands` && failCommands) {
          response
            .writeHead(409)
            .end(JSON.stringify({ error: "server_offline", message: "Server ist aus." }));
        } else if (
          path === `${base}/commands` ||
          path === `${base}/power` ||
          (request.method === "POST" && path === `${base}/backups`) ||
          (request.method === "DELETE" && path.startsWith(`${base}/backups/`))
        ) {
          response.writeHead(204).end();
        } else {
          response.writeHead(404).end();
        }
      });
    });
    await new Promise<void>((resolve) => daemon.listen(0, "127.0.0.1", resolve));
    const { port } = daemon.address() as AddressInfo;

    const location = await db.location.create({ data: { short: `sc-${marker}` } });
    locationId = location.id;
    const node = await db.node.create({
      data: {
        locationId,
        uuid: randomUUID(),
        name: `sched-${marker}`,
        scheme: "http",
        fqdn: "127.0.0.1",
        daemonPort: port,
        memory: 1024,
        disk: 1024,
        tokenId: `sch${marker}`,
        token: encryptSecret("geheim", appKey),
      },
    });
    const owner = await db.user.create({
      data: { email: `sc-${marker}@example.test`, username: `sc${marker}` },
    });
    ownerId = owner.id;
    const nest = await db.nest.create({
      data: { uuid: randomUUID(), name: `sc-${marker}`, author: "test@example.test" },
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
    const allocation = await db.allocation.create({
      data: { nodeId: node.id, ip: "127.0.0.1", port: 25565 },
    });
    const server = await db.server.create({
      data: {
        uuid: serverUuid,
        shortId: serverUuid.slice(0, 8),
        name: "Zeitpläne",
        ownerId,
        nodeId: node.id,
        eggId: egg.id,
        allocationId: allocation.id,
        image: "alpine:3",
        startup: "./start",
        memory: 1024,
        disk: 1024,
        cpu: 100,
        backupLimit: 2,
      },
    });
    serverId = server.id;
  });

  beforeEach(async () => {
    calls.length = 0;
    powerState = "running";
    failCommands = false;
    await db.schedule.deleteMany({ where: { serverId } });
    await db.backup.deleteMany({ where: { serverId } });
    await db.activityLog.deleteMany({ where: { serverId } });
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

  /** Beansprucht fällige Zeitpläne; fremde (aus anderen Tests) werden gleich wieder freigegeben. */
  async function claimOwn(now: Date) {
    const claimed = await claimDueSchedules(db, now);
    const own = await db.schedule.findMany({ where: { serverId }, select: { id: true } });
    const ownIds = new Set(own.map((row) => row.id));
    const foreign = claimed.filter((entry) => !ownIds.has(entry.scheduleId)).map((entry) => entry.scheduleId);
    if (foreign.length > 0) {
      await db.schedule.updateMany({
        where: { id: { in: foreign } },
        data: { isProcessing: false, processingAt: null },
      });
    }
    return claimed.filter((entry) => ownIds.has(entry.scheduleId));
  }

  it("beansprucht fällige und angeforderte Zeitpläne genau einmal", async () => {
    const now = new Date();
    const due = await db.schedule.create({
      data: { serverId, name: "fällig", ...cron(), nextRunAt: new Date(now.getTime() - 1000) },
    });
    const later = await db.schedule.create({
      data: { serverId, name: "später", ...cron(), nextRunAt: new Date(now.getTime() + 3600_000) },
    });
    const manual = await db.schedule.create({
      data: { serverId, name: "manuell", ...cron(), enabled: false, runRequestedAt: now },
    });
    const unplanned = await db.schedule.create({ data: { serverId, name: "ohne Termin", ...cron() } });
    const stale = await db.schedule.create({
      data: {
        serverId,
        name: "hängt",
        ...cron(),
        isProcessing: true,
        processingAt: new Date(now.getTime() - SCHEDULE_STALE_MS - 1000),
        nextRunAt: new Date(now.getTime() - 1000),
      },
    });

    const claimed = await claimOwn(now);
    expect(claimed.map((entry) => entry.scheduleId).sort()).toEqual([due.id, manual.id, stale.id].sort());
    expect(claimed.find((entry) => entry.scheduleId === manual.id)?.manual).toBe(true);
    expect(claimed.find((entry) => entry.scheduleId === due.id)?.manual).toBe(false);
    expect(await claimOwn(now)).toEqual([]);

    const rows = new Map((await db.schedule.findMany({ where: { serverId } })).map((row) => [row.id, row]));
    expect(rows.get(manual.id)?.runRequestedAt).toBeNull();
    expect(rows.get(later.id)?.isProcessing).toBe(false);
    expect(rows.get(unplanned.id)?.nextRunAt?.getTime()).toBeGreaterThan(now.getTime());
  });

  it("führt Aufgaben der Reihe nach aus und rotiert Backups", async () => {
    const old = new Date(Date.now() - 86_400_000 * 3);
    const lockedOld = await db.backup.create({
      data: {
        uuid: randomUUID(),
        serverId,
        targetId: "local",
        name: "gesperrt",
        ignoredFiles: [],
        locked: true,
        isSuccessful: true,
        completedAt: old,
        createdAt: old,
      },
    });
    const rotated = await db.backup.create({
      data: {
        uuid: randomUUID(),
        serverId,
        targetId: "local",
        name: "alt",
        ignoredFiles: [],
        isSuccessful: true,
        completedAt: new Date(old.getTime() + 1000),
        createdAt: new Date(old.getTime() + 1000),
      },
    });
    const schedule = await db.schedule.create({
      data: {
        serverId,
        name: "Nachts",
        ...cron(),
        isProcessing: true,
        processingAt: new Date(),
        tasks: {
          create: [
            { sequence: 0, action: "COMMAND", payload: "say Neustart" },
            { sequence: 1, action: "POWER", payload: "restart", timeOffset: 30 },
            {
              sequence: 2,
              action: "BACKUP",
              payload: JSON.stringify({ ignore: ["*.log"], targetId: "local" }),
              timeOffset: 5,
            },
          ],
        },
      },
    });
    const slept: number[] = [];
    const result = await runSchedule(db, appKey, schedule.id, {
      sleep: (ms) => {
        slept.push(ms);
        return Promise.resolve();
      },
      daemon: { timeoutMs: 2000 },
    });

    expect(result).toMatchObject({ status: "ok", error: null });
    expect(result.tasks.map((task) => task.ok)).toEqual([true, true, true]);
    expect(slept).toEqual([30_000, 5000]);
    const base = `/api/servers/${serverUuid}`;
    expect(calls.map((call) => `${call.method} ${call.path}`)).toEqual([
      `POST ${base}/commands`,
      `POST ${base}/power`,
      `DELETE ${base}/backups/${rotated.uuid}`,
      expect.stringMatching(new RegExp(`^POST ${base}/backups$`)),
    ]);
    expect(calls[0]?.body).toEqual({ command: "say Neustart" });
    expect(calls[1]?.body).toEqual({ action: "restart" });

    const backups = await db.backup.findMany({ where: { serverId }, orderBy: { createdAt: "asc" } });
    expect(backups.map((backup) => backup.id)).toContain(lockedOld.id);
    expect(backups.map((backup) => backup.id)).not.toContain(rotated.id);
    const created = backups.find((backup) => backup.id !== lockedOld.id);
    expect(created?.name.startsWith("Nachts – ")).toBe(true);
    expect(created?.ignoredFiles).toEqual(["*.log"]);
    expect(calls[3]?.body).toEqual({ backup: created?.uuid });

    const row = await db.schedule.findUniqueOrThrow({ where: { id: schedule.id } });
    expect(row).toMatchObject({
      isProcessing: false,
      processingAt: null,
      lastRunStatus: "ok",
      lastRunError: null,
    });
    expect(row.nextRunAt?.getTime()).toBeGreaterThan(Date.now());
    const events = (await db.activityLog.findMany({ where: { serverId } }))
      .map((entry) => entry.event)
      .sort();
    expect(events).toEqual(["server:backup.created", "server:backup.deleted"]);
  });

  it("bricht beim ersten Fehler ab, außer die Aufgabe erlaubt das Weitermachen", async () => {
    failCommands = true;
    const schedule = await db.schedule.create({
      data: {
        serverId,
        name: "Fehler",
        ...cron(),
        enabled: false,
        isProcessing: true,
        processingAt: new Date(),
        tasks: {
          create: [
            { sequence: 0, action: "COMMAND", payload: "say eins", continueOnFailure: true },
            { sequence: 1, action: "COMMAND", payload: "say zwei" },
            { sequence: 2, action: "POWER", payload: "stop" },
          ],
        },
      },
    });
    const result = await runSchedule(db, appKey, schedule.id, { daemon: { timeoutMs: 2000 } });
    expect(result.status).toBe("failed");
    expect(result.tasks.map((task) => task.ok)).toEqual([false, false]);
    expect(calls.filter((call) => call.path.endsWith("/power"))).toEqual([]);

    const row = await db.schedule.findUniqueOrThrow({ where: { id: schedule.id } });
    expect(row.lastRunStatus).toBe("failed");
    expect(row.lastRunError).toMatch(/^Aufgabe 1: /);
    // Inaktiv: kein nächster Termin
    expect(row.nextRunAt).toBeNull();
    const failed = await db.activityLog.findFirstOrThrow({
      where: { serverId, event: "server:schedule.failed" },
    });
    expect(failed.properties).toMatchObject({ scheduleId: schedule.id, name: "Fehler" });
  });

  it("überspringt Zeitpläne „nur wenn online“, solange der Server aus ist", async () => {
    powerState = "offline";
    const schedule = await db.schedule.create({
      data: {
        serverId,
        name: "Online",
        ...cron(),
        onlyWhenOnline: true,
        isProcessing: true,
        processingAt: new Date(),
        tasks: { create: [{ sequence: 0, action: "COMMAND", payload: "say hallo" }] },
      },
    });
    const result = await runSchedule(db, appKey, schedule.id, { daemon: { timeoutMs: 2000 } });
    expect(result.status).toBe("skipped");
    expect(calls.map((call) => call.method)).toEqual(["GET"]);
    const row = await db.schedule.findUniqueOrThrow({ where: { id: schedule.id } });
    expect(row).toMatchObject({ lastRunStatus: "skipped", isProcessing: false });
  });

  it("gibt den Zeitplan frei, wenn der Worker während einer Wartezeit beendet wird", async () => {
    const schedule = await db.schedule.create({
      data: {
        serverId,
        name: "Abbruch",
        ...cron(),
        isProcessing: true,
        processingAt: new Date(),
        tasks: { create: [{ sequence: 0, action: "COMMAND", payload: "say spät", timeOffset: 600 }] },
      },
    });
    const controller = new AbortController();
    const running = runSchedule(db, appKey, schedule.id, { signal: controller.signal });
    controller.abort();
    const result = await running;
    expect(result).toMatchObject({ status: "failed", error: "Der Worker wurde beendet." });
    expect(calls).toEqual([]);
    expect(await db.schedule.findUniqueOrThrow({ where: { id: schedule.id } })).toMatchObject({
      isProcessing: false,
    });
  });

  it("benennt Backups mit Zeitplan und Uhrzeit in Berlin", () => {
    expect(scheduledBackupName("Täglich", new Date("2026-07-01T02:00:00Z"))).toBe(
      "Täglich – 01.07.26, 04:00",
    );
  });
});
