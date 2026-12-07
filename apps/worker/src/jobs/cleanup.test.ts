import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDatabaseClient, type DatabaseClient } from "@gsp/db";
import { hashToken } from "@gsp/shared/server";
import { runCleanup } from "./cleanup";

const DAY = 24 * 60 * 60 * 1000;
const databaseUrl = process.env.DATABASE_URL;

/** Integrationstest gegen eine echte, migrierte MariaDB (lokal oder in der CI). */
describe.runIf(Boolean(databaseUrl))("runCleanup", () => {
  let db: DatabaseClient;
  let userId: string;
  const now = new Date();
  const marker = randomUUID().slice(0, 8);

  beforeAll(async () => {
    db = createDatabaseClient({ url: databaseUrl ?? "", connectionLimit: 2 });
    const user = await db.user.create({
      data: { email: `cleanup-${marker}@test.local`, username: `cleanup-${marker}` },
    });
    userId = user.id;

    await db.session.createMany({
      data: [
        { tokenHash: hashToken(`expired-${marker}`), userId, expiresAt: new Date(now.getTime() - 1000) },
        { tokenHash: hashToken(`valid-${marker}`), userId, expiresAt: new Date(now.getTime() + DAY) },
      ],
    });
    await db.userToken.createMany({
      data: [
        {
          userId,
          type: "PASSWORD_RESET",
          tokenHash: hashToken(`old-${marker}`),
          expiresAt: new Date(now.getTime() - 2 * DAY),
        },
        {
          userId,
          type: "EMAIL_VERIFY",
          tokenHash: hashToken(`used-${marker}`),
          expiresAt: new Date(now.getTime() + DAY),
          usedAt: new Date(now.getTime() - 2 * DAY),
        },
        {
          userId,
          type: "PASSWORD_RESET",
          tokenHash: hashToken(`fresh-${marker}`),
          expiresAt: new Date(now.getTime() - 1000),
        },
      ],
    });
    await db.activityLog.createMany({
      data: [
        {
          event: "test:old",
          actorId: userId,
          properties: {},
          createdAt: new Date(now.getTime() - 400 * DAY),
        },
        { event: "test:new", actorId: userId, properties: {}, createdAt: now },
      ],
    });
  });

  afterAll(async () => {
    await db.activityLog.deleteMany({ where: { actorId: userId } });
    await db.user.delete({ where: { id: userId } });
    await db.$disconnect();
  });

  it("löscht nur Abgelaufenes und behält frische Einträge", async () => {
    const result = await runCleanup(db, now);
    expect(result.sessions).toBeGreaterThanOrEqual(1);
    expect(result.userTokens).toBeGreaterThanOrEqual(2);
    expect(result.activities).toBeGreaterThanOrEqual(1);

    const sessions = await db.session.findMany({ where: { userId } });
    expect(sessions.map((session) => session.tokenHash)).toEqual([hashToken(`valid-${marker}`)]);

    const tokens = await db.userToken.findMany({ where: { userId } });
    expect(tokens.map((token) => token.tokenHash)).toEqual([hashToken(`fresh-${marker}`)]);

    const activities = await db.activityLog.findMany({ where: { actorId: userId } });
    expect(activities.map((entry) => entry.event)).toEqual(["test:new"]);
  });
});
