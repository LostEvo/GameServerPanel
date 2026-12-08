import { randomBytes, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDatabaseClient, type DatabaseClient } from "@gsp/db";
import { DAEMON_UPDATE_RETRY_MS } from "@gsp/shared";
import { encryptSecret, type DaemonTarget } from "@gsp/shared/server";
import { runDaemonUpdates } from "./daemon-updates";

const databaseUrl = process.env.DATABASE_URL;
const sha = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

/** Integrationstest mit echter MariaDB; Anfragen an die Nodes sind Attrappen. */
describe.runIf(Boolean(databaseUrl))("Daemon-Updates", () => {
  let db: DatabaseClient;
  let locationId: string;
  let updateDir: string;
  const appKey = randomBytes(32);
  const marker = randomUUID().slice(0, 8);
  const now = new Date();
  const ids: Record<string, string> = {};

  beforeAll(async () => {
    db = createDatabaseClient({ url: databaseUrl ?? "", connectionLimit: 3 });
    updateDir = await mkdtemp(join(tmpdir(), "gsp-updates-"));
    await mkdir(join(updateDir, "daemon"));
    await writeFile(
      join(updateDir, "daemon", "manifest.json"),
      JSON.stringify({
        version: `v2-${marker}`,
        binaries: { "linux-amd64": { name: "gsp-daemon-linux-amd64", sha256: sha, size: 10 } },
      }),
    );
    const location = await db.location.create({ data: { short: `du-${marker}` } });
    locationId = location.id;
    const create = async (name: string, data: Record<string, unknown>) => {
      const node = await db.node.create({
        data: {
          locationId,
          uuid: randomUUID(),
          name: `${name}-${marker}`,
          fqdn: `${name}.${marker}.test`,
          memory: 1024,
          disk: 1024,
          tokenId: `${name.slice(0, 4)}${marker}`,
          token: encryptSecret("geheim", appKey),
          lastSeenAt: now,
          daemonVersion: `v1-${marker}`,
          daemonApiVersion: 4,
          ...data,
        },
      });
      ids[name] = node.id;
    };
    await create("outdated", {});
    await create("current", {
      daemonVersion: `v2-${marker}`,
      daemonUpdateVersion: `v2-${marker}`,
      daemonUpdateRequestedAt: now,
    });
    await create("old", { daemonApiVersion: 3 });
    await create("offline", { offlineSince: now });
    await create("maint", { maintenance: true });
    await create("running", {
      daemonUpdateVersion: `v2-${marker}`,
      daemonUpdateRequestedAt: new Date(now.getTime() - 60_000),
    });
    await create("broken", {
      daemonUpdateVersion: `v2-${marker}`,
      daemonUpdateRequestedAt: new Date(now.getTime() - DAEMON_UPDATE_RETRY_MS - 1000),
      daemonUpdateError: "alt",
    });
  });

  afterAll(async () => {
    await db.node.deleteMany({ where: { locationId } });
    await db.location.delete({ where: { id: locationId } });
    await db.$disconnect();
  });

  it("stößt fällige Nodes an, fragt laufende ab und räumt erledigte auf", async () => {
    const requested: string[] = [];
    const polled: string[] = [];
    const result = await runDaemonUpdates(db, appKey, updateDir, {
      now,
      request: (target: DaemonTarget, manifest) => {
        requested.push(target.fqdn);
        return Promise.resolve({
          version: manifest.version,
          error: target.fqdn.startsWith("broken") ? "kein Dienst" : null,
        });
      },
      poll: (target: DaemonTarget) => {
        polled.push(target.fqdn);
        return Promise.resolve("Prüfsumme stimmt nicht");
      },
    });
    const mine = (list: string[]) => list.filter((fqdn) => fqdn.includes(marker)).sort();
    expect(mine(requested)).toEqual([`broken.${marker}.test`, `outdated.${marker}.test`]);
    expect(mine(polled)).toEqual([`running.${marker}.test`]);
    expect(result.version).toBe(`v2-${marker}`);

    const nodes = await db.node.findMany({ where: { locationId } });
    const byName = new Map(nodes.map((node) => [node.name.replace(`-${marker}`, ""), node]));
    expect(byName.get("outdated")).toMatchObject({
      daemonUpdateVersion: `v2-${marker}`,
      daemonUpdateError: null,
    });
    expect(byName.get("current")).toMatchObject({ daemonUpdateVersion: null, daemonUpdateRequestedAt: null });
    expect(byName.get("running")?.daemonUpdateError).toBe("Prüfsumme stimmt nicht");
    expect(byName.get("broken")?.daemonUpdateError).toBe("kein Dienst");
    expect(byName.get("old")?.daemonUpdateVersion).toBeNull();
    expect(byName.get("maint")?.daemonUpdateVersion).toBeNull();
    expect(byName.get("offline")?.daemonUpdateVersion).toBeNull();
  });

  it("tut ohne Manifest nichts", async () => {
    const result = await runDaemonUpdates(db, appKey, join(updateDir, "fehlt"), {
      request: () => {
        throw new Error("nicht erwartet");
      },
    });
    expect(result.version).toBeNull();
  });
});
