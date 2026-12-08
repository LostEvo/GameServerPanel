import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  createDatabaseClient,
  NOTIFICATION_PENDING_LIMIT,
  queueNotification,
  type DatabaseClient,
} from "@gsp/db";
import type { DiscordWebhookPayload } from "@gsp/shared";
import { encryptSecret, type DiscordSendResult } from "@gsp/shared/server";
import {
  deliverNotifications,
  NODE_OFFLINE_AFTER_MS,
  NOTIFICATION_MAX_ATTEMPTS,
  retryDelay,
  updateNodeAvailability,
} from "./notifications";

const databaseUrl = process.env.DATABASE_URL;

/** Integrationstest gegen eine echte MariaDB; Discord wird durch eine Funktion ersetzt. */
describe.runIf(Boolean(databaseUrl))("Benachrichtigungen", () => {
  let db: DatabaseClient;
  const appKey = randomBytes(32);
  const marker = randomUUID().slice(0, 8);
  const serverUuid = randomUUID();
  let locationId: string;
  let nodeId: string;
  let ownerId: string;
  let nestId: string;
  let serverId: string;
  const targetIds: string[] = [];

  /** Webhook-Adresse je Ziel; das Verhalten der Attrappe hängt an der Adresse */
  const behavior = new Map<string, () => DiscordSendResult>();
  const sent: { url: string; payload: DiscordWebhookPayload }[] = [];
  function send(url: string, payload: DiscordWebhookPayload): Promise<DiscordSendResult> {
    sent.push({ url, payload });
    return Promise.resolve(behavior.get(url)?.() ?? { ok: true });
  }

  function webhook(name: string): string {
    const id = String(
      100000000000000000n + BigInt(parseInt(marker, 16)) + BigInt(name.length * 7 + name.charCodeAt(0)),
    );
    return `https://discord.com/api/webhooks/${id}/${name}-${marker}-0123456789abcdefghij`;
  }

  async function target(
    name: string,
    events: string[],
    options: { server?: boolean; enabled?: boolean } = {},
  ) {
    const created = await db.notificationTarget.create({
      data: {
        name: `${name}-${marker}`,
        serverId: options.server ? serverId : null,
        webhookUrl: encryptSecret(webhook(name), appKey),
        events,
        locale: "de",
        enabled: options.enabled ?? true,
      },
    });
    targetIds.push(created.id);
    return created;
  }

  /** Läuft, bis keine eigene Zustellung mehr fällig ist (fremde aus anderen Tests werden mit zugestellt). */
  async function deliverAll(now: Date) {
    for (let round = 0; round < 10; round += 1) {
      await deliverNotifications(db, appKey, { appUrl: "https://panel.example", now, send });
      const due = await db.notificationDelivery.count({
        where: { targetId: { in: targetIds }, status: "PENDING", nextAttemptAt: { lte: now } },
      });
      if (due === 0) {
        return;
      }
    }
    throw new Error("Zustellungen bleiben fällig");
  }

  beforeAll(async () => {
    db = createDatabaseClient({ url: databaseUrl ?? "", connectionLimit: 3 });
    const location = await db.location.create({ data: { short: `nt-${marker}` } });
    locationId = location.id;
    const node = await db.node.create({
      data: {
        locationId,
        uuid: randomUUID(),
        name: `notify-${marker}`,
        scheme: "http",
        fqdn: "127.0.0.1",
        daemonPort: 9,
        memory: 1024,
        disk: 1024,
        tokenId: `nt${marker}`,
        token: encryptSecret("geheim", appKey),
      },
    });
    nodeId = node.id;
    const owner = await db.user.create({
      data: { email: `nt-${marker}@example.test`, username: `nt${marker}` },
    });
    ownerId = owner.id;
    const nest = await db.nest.create({
      data: { uuid: randomUUID(), name: `nt-${marker}`, author: "test@example.test" },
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
        name: "Benachrichtigungen",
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
    await db.notificationTarget.deleteMany({ where: { id: { in: targetIds } } });
    await db.server.deleteMany({ where: { id: serverId } });
    await db.egg.deleteMany({ where: { nestId } });
    await db.nest.deleteMany({ where: { id: nestId } });
    await db.user.deleteMany({ where: { id: ownerId } });
    await db.node.deleteMany({ where: { locationId } });
    await db.location.delete({ where: { id: locationId } });
    await db.$disconnect();
  });

  it("verteilt Ereignisse an globale und Server-Ziele, stellt zu und beachtet Rate-Limits", async () => {
    const global = await target("global", ["server.crashed", "node.offline", "node.online"]);
    const own = await target("server", ["server.crashed", "backup.failed"], { server: true });
    const disabled = await target("aus", ["server.crashed"], { enabled: false });
    const at = new Date().toISOString();

    await queueNotification(db, "server.crashed", {
      serverId,
      data: { server: { name: "Survival", shortId: "abcd1234" }, exitCode: 1, crashes: 1, restartIn: 10, at },
    });
    await queueNotification(db, "backup.failed", {
      serverId,
      data: { server: { name: "Survival", shortId: "abcd1234" }, backup: "Nachts", error: "Kein Platz", at },
    });
    // Node-Ereignisse nie an Server-Ziele, selbst wenn eine Server-ID mitkommt
    await queueNotification(db, "node.offline", { serverId, data: { node: { name: "node1" }, at } });

    const queued = await db.notificationDelivery.findMany({
      where: { targetId: { in: [global.id, own.id, disabled.id] } },
      orderBy: { createdAt: "asc" },
    });
    expect(
      queued
        .filter((entry) => entry.targetId === global.id)
        .map((entry) => entry.event)
        .sort(),
    ).toEqual(["node.offline", "server.crashed"]);
    expect(
      queued
        .filter((entry) => entry.targetId === own.id)
        .map((entry) => entry.event)
        .sort(),
    ).toEqual(["backup.failed", "server.crashed"]);
    expect(queued.some((entry) => entry.targetId === disabled.id)).toBe(false);

    // Das Server-Ziel ist begrenzt: die erste Nachricht scheitert mit 429, die zweite wartet mit
    behavior.set(webhook("server"), () => ({
      ok: false,
      retry: true,
      retryAfterMs: 2000,
      message: "Discord begrenzt gerade die Nachrichten (HTTP 429).",
    }));
    const now = new Date(Date.now() + 1000);
    await deliverAll(now);

    const globalRows = await db.notificationDelivery.findMany({ where: { targetId: global.id } });
    expect(globalRows.every((entry) => entry.status === "SENT" && entry.attempts === 1)).toBe(true);
    const crash = sent.find(
      (entry) => entry.url === webhook("global") && entry.payload.embeds[0]?.title === "Server abgestürzt",
    );
    expect(crash?.payload.embeds[0]?.url).toBe("https://panel.example/servers/abcd1234");
    expect(
      (await db.notificationTarget.findUniqueOrThrow({ where: { id: global.id } })).lastSentAt,
    ).not.toBeNull();

    const ownRows = await db.notificationDelivery.findMany({
      where: { targetId: own.id },
      orderBy: { attempts: "desc" },
    });
    expect(ownRows.map((entry) => [entry.status, entry.attempts])).toEqual([
      ["PENDING", 1],
      ["PENDING", 0],
    ]);
    expect(ownRows.every((entry) => entry.nextAttemptAt.getTime() === now.getTime() + 2000)).toBe(true);
    expect((await db.notificationTarget.findUniqueOrThrow({ where: { id: own.id } })).lastError).toContain(
      "429",
    );

    // Danach ist der Webhook gelöscht: alles scheitert, das Ziel wird deaktiviert
    behavior.set(webhook("server"), () => ({
      ok: false,
      retry: false,
      gone: true,
      message: "Discord kennt diesen Webhook nicht mehr (HTTP 404).",
    }));
    await deliverAll(new Date(now.getTime() + 3000));
    const gone = await db.notificationDelivery.findMany({ where: { targetId: own.id } });
    expect(gone.map((entry) => entry.status)).toEqual(["FAILED", "FAILED"]);
    const ownAfter = await db.notificationTarget.findUniqueOrThrow({ where: { id: own.id } });
    expect(ownAfter.enabled).toBe(false);
    expect(ownAfter.lastError).toContain("404");
  });

  it("gibt nach der Höchstzahl an Versuchen auf und nimmt bei vollem Ausgang nichts mehr an", async () => {
    const flaky = await target("wackel", ["backup.completed"], { server: true });
    behavior.set(webhook("wackel"), () => ({
      ok: false,
      retry: true,
      retryAfterMs: null,
      message: "Fehler bei Discord (HTTP 502).",
    }));
    const at = new Date().toISOString();
    const delivery = await db.notificationDelivery.create({
      data: {
        targetId: flaky.id,
        event: "backup.completed",
        data: { at },
        attempts: NOTIFICATION_MAX_ATTEMPTS - 2,
      },
    });
    const now = new Date(Date.now() + 1000);
    await deliverAll(now);
    const retried = await db.notificationDelivery.findUniqueOrThrow({ where: { id: delivery.id } });
    expect(retried.status).toBe("PENDING");
    expect(retried.nextAttemptAt.getTime()).toBe(now.getTime() + retryDelay(NOTIFICATION_MAX_ATTEMPTS - 1));
    await deliverAll(retried.nextAttemptAt);
    const failed = await db.notificationDelivery.findUniqueOrThrow({ where: { id: delivery.id } });
    expect(failed.status).toBe("FAILED");
    expect(failed.attempts).toBe(NOTIFICATION_MAX_ATTEMPTS);
    expect(failed.error).toContain("502");

    // Voller Ausgang: weitere Ereignisse für dieses Ziel werden verworfen
    await db.notificationDelivery.createMany({
      data: Array.from({ length: NOTIFICATION_PENDING_LIMIT }, () => ({
        targetId: flaky.id,
        event: "backup.completed",
        data: { at },
        nextAttemptAt: new Date(Date.now() + 3600_000),
      })),
    });
    await queueNotification(db, "backup.completed", { serverId, data: { at } });
    expect(await db.notificationDelivery.count({ where: { targetId: flaky.id, status: "PENDING" } })).toBe(
      NOTIFICATION_PENDING_LIMIT,
    );
  });

  it("meldet Ausfall und Rückkehr einer Node genau einmal", async () => {
    const watcher = await target("nodes", ["node.offline", "node.online"]);
    const now = new Date();
    // Frisch angelegt und nie erreicht: kein Ausfall
    expect(await updateNodeAvailability(db, [{ nodeId, ok: false }], now)).toEqual({ offline: 0, online: 0 });

    const lastSeen = new Date(now.getTime() - NODE_OFFLINE_AFTER_MS - 60_000);
    await db.node.update({ where: { id: nodeId }, data: { lastSeenAt: lastSeen } });
    expect(await updateNodeAvailability(db, [{ nodeId, ok: false }], now)).toEqual({ offline: 1, online: 0 });
    expect(await updateNodeAvailability(db, [{ nodeId, ok: false }], now)).toEqual({ offline: 0, online: 0 });
    expect((await db.node.findUniqueOrThrow({ where: { id: nodeId } })).offlineSince).toEqual(lastSeen);

    const back = new Date(lastSeen.getTime() + 600_000);
    expect(await updateNodeAvailability(db, [{ nodeId, ok: true }], back)).toEqual({ offline: 0, online: 1 });
    expect(await updateNodeAvailability(db, [{ nodeId, ok: true }], back)).toEqual({ offline: 0, online: 0 });

    const events = await db.notificationDelivery.findMany({
      where: { targetId: watcher.id },
      orderBy: { createdAt: "asc" },
    });
    expect(events.map((entry) => entry.event)).toEqual(["node.offline", "node.online"]);
    expect(events[1]?.data).toMatchObject({ node: { name: `notify-${marker}` }, downtime: 600 });
  });
});
