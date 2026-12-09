import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { fetchPelicanSnapshot, PelicanError } from "../server/pelican-client";
import type { PelicanSnapshot } from "./api";
import { pelicanUrlSchema } from "./api";
import { parseEggFile } from "../eggs/transfer";
import {
  PELICAN_FIXTURE_KEY,
  PELICAN_FIXTURE_SERVERS,
  pelicanFixtureResponse,
  type FixturePanel,
} from "./fixture";
import { mapPelicanPermissions } from "./permissions";
import {
  buildImportPlan,
  defaultChoices,
  parsePasswordHashes,
  sanitizeUsername,
  type ImportChoices,
  type PlanContext,
} from "./plan";

const BASE = "https://pelican.example";

/** fetch gegen die Fixture-Installation; zählt die Anfragen. */
function fixtureFetch(
  key = PELICAN_FIXTURE_KEY,
  log: string[] = [],
  panel: FixturePanel = "pelican",
): typeof fetch {
  return (input, init) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    const headers = new Headers(init?.headers);
    log.push(`${url.pathname}${url.search}`);
    const response = pelicanFixtureResponse(
      init?.method ?? "GET",
      `${url.pathname}${url.search}`,
      headers.get("authorization"),
      key,
      panel,
    );
    return Promise.resolve(
      new Response(response.body, {
        status: response.status,
        headers: { "content-type": response.contentType },
      }),
    );
  };
}

async function snapshot(): Promise<PelicanSnapshot> {
  return fetchPelicanSnapshot(BASE, PELICAN_FIXTURE_KEY, {
    fetchImpl: fixtureFetch(),
    now: () => new Date("2026-12-07T18:00:00Z"),
  });
}

const gmodEnv = (
  JSON.parse(readFileSync(new URL("../../../db/eggs/garrys-mod.json", import.meta.url), "utf8")) as {
    variables: { env_variable: string }[];
  }
).variables.map((variable) => variable.env_variable);

function context(overrides: Partial<PlanContext> = {}): PlanContext {
  return {
    users: [{ id: "u-admin", email: "admin@lostevo.example", username: "admin" }],
    eggs: [
      {
        id: "egg-gmod",
        uuid: "f0cae62a-8879-4cb7-9c6e-ebadeb7709f1",
        name: "Garry's Mod",
        nestName: "Source Engine",
        envNames: gmodEnv,
      },
      {
        id: "egg-paper",
        uuid: "536b9c90-a9e7-48fc-a544-7bb47f1dcdca",
        name: "Paper",
        nestName: "Minecraft",
        envNames: [],
      },
    ],
    nodes: [
      {
        id: "node-1",
        name: "node1",
        fqdn: "node1.lostevo.example",
        allocations: [
          { id: "alloc-27015", ip: "0.0.0.0", port: 27015, serverId: null },
          { id: "alloc-2456", ip: "0.0.0.0", port: 2456, serverId: "server-other" },
        ],
      },
    ],
    servers: [],
    ...overrides,
  };
}

describe("Pelican-Client", () => {
  it("liest Nutzer, Nodes, Eggs mit Export und Server seitenweise", async () => {
    const log: string[] = [];
    const result = await fetchPelicanSnapshot(BASE, PELICAN_FIXTURE_KEY, {
      fetchImpl: fixtureFetch(PELICAN_FIXTURE_KEY, log),
    });
    expect(result.users.map((user) => user.username)).toEqual(["Admin.Lostevo", "spieler_max", "jo"]);
    expect(result.nodes[0]?.fqdn).toBe("node1.lostevo.example");
    expect(result.servers.map((server) => server.uuid)).toEqual(Object.values(PELICAN_FIXTURE_SERVERS));
    expect(result.servers[0]?.relationships?.subusers?.data[0]?.attributes.permissions).toContain(
      "control.console",
    );
    const eggs = Object.fromEntries(result.eggs.map((egg) => [egg.id, egg]));
    expect(eggs[7]?.exportText).toContain("PLCN_v3");
    expect(eggs[9]).toMatchObject({ exportText: null, exportError: "HTTP 500" });
    expect(eggs[3]).toMatchObject({ exportText: null, exportError: "HTTP 404" });
    expect(log).toContain(
      "/api/application/servers?page=1&per_page=100&include=allocations%2Cvariables%2Csubusers",
    );
  });

  it("erkennt Pterodactyl und baut Egg-Dateien mit aufgelöster Vererbung", async () => {
    const log: string[] = [];
    const result = await fetchPelicanSnapshot(BASE, PELICAN_FIXTURE_KEY, {
      fetchImpl: fixtureFetch(PELICAN_FIXTURE_KEY, log, "pterodactyl"),
    });
    expect(result.source).toBe("pterodactyl");
    expect(result.servers).toHaveLength(3);
    expect(log).toContain("/api/application/nests/2/eggs?page=1&per_page=100&include=variables");
    expect(log.some((entry) => entry.includes("/export"))).toBe(false);
    const eggs = Object.fromEntries(result.eggs.map((egg) => [egg.id, egg]));
    expect(Object.keys(eggs).sort()).toEqual(["3", "7", "9"]);

    const gmod = parseEggFile(eggs[3]?.exportText ?? "");
    expect(gmod.ok && gmod.format).toBe("PTDL_v2");
    expect(gmod.ok && gmod.egg).toMatchObject({
      name: "Garry's Mod",
      stopCommand: "quit",
      startupDetection: { done: "gameserver Steam ID" },
      installContainer: "ghcr.io/pterodactyl/installers:debian",
    });
    expect(gmod.ok && gmod.egg.variables[0]).toMatchObject({
      envName: "SRCDS_MAP",
      defaultValue: "gm_flatgrass",
    });

    const valheim = parseEggFile(eggs[7]?.exportText ?? "");
    expect(valheim.ok).toBe(true);
    expect(valheim.ok && valheim.egg).toMatchObject({
      stopCommand: "^C",
      startupDetection: { done: "Game server connected" },
      configFiles: { "server.cfg": { parser: "file" } },
      installScript: "#!/bin/bash\necho steam\n",
      dockerImages: { "ghcr.io/parkervcp/games:valheim": "ghcr.io/parkervcp/games:valheim" },
    });
    expect(valheim.ok && valheim.egg.variables.map((variable) => variable.envName)).toEqual([
      "SERVER_NAME",
      "WORLD",
    ]);
    expect(await snapshot()).toMatchObject({ source: "pelican" });
  });

  it("meldet falsche Keys und Adressen verständlich", async () => {
    await expect(
      fetchPelicanSnapshot(BASE, "papp_falsch0123456789", { fetchImpl: fixtureFetch() }),
    ).rejects.toMatchObject({
      kind: "unauthorized",
    });
    const html: typeof fetch = () => Promise.resolve(new Response("<html>Login</html>", { status: 200 }));
    await expect(fetchPelicanSnapshot(BASE, PELICAN_FIXTURE_KEY, { fetchImpl: html })).rejects.toMatchObject({
      kind: "not_pelican",
    });
    const redirect: typeof fetch = () =>
      Promise.resolve(new Response(null, { status: 302, headers: { location: "/login" } }));
    await expect(
      fetchPelicanSnapshot(BASE, PELICAN_FIXTURE_KEY, { fetchImpl: redirect }),
    ).rejects.toBeInstanceOf(PelicanError);
    const huge: typeof fetch = () => Promise.resolve(new Response("x".repeat(2048), { status: 200 }));
    await expect(
      fetchPelicanSnapshot(BASE, PELICAN_FIXTURE_KEY, { fetchImpl: huge, maxBytes: 1024 }),
    ).rejects.toMatchObject({
      kind: "too_large",
    });
    const down: typeof fetch = () =>
      Promise.reject(new TypeError("fetch failed", { cause: new Error("ECONNREFUSED") }));
    await expect(fetchPelicanSnapshot(BASE, PELICAN_FIXTURE_KEY, { fetchImpl: down })).rejects.toMatchObject({
      kind: "unreachable",
      message: "ECONNREFUSED",
    });
  });

  it("normalisiert die Adresse des Panels", () => {
    expect(pelicanUrlSchema.parse(" https://panel.example.com/api/application/ ")).toBe(
      "https://panel.example.com",
    );
    expect(pelicanUrlSchema.parse("http://10.0.0.5:8080/")).toBe("http://10.0.0.5:8080");
    expect(pelicanUrlSchema.safeParse("ftp://panel.example.com").success).toBe(false);
  });
});

describe("Rechte von Sub-Usern", () => {
  it("übersetzt Pelican-Rechte und ergänzt Voraussetzungen", () => {
    const mapped = mapPelicanPermissions([
      "websocket.connect",
      "control.console",
      "control.stop",
      "file.update",
      "settings.description",
      "mount.read",
      "plugin.custom",
    ]);
    expect(mapped.permissions).toEqual([
      "control.console.read",
      "control.console.write",
      "control.kill",
      "control.stop",
      "file.read",
      "file.read-content",
      "file.update",
      "logs.read",
      "settings.rename",
    ]);
    expect(mapped.unknown).toEqual(["plugin.custom"]);
  });
});

describe("Benutzernamen und Passwort-Hashes", () => {
  it("macht Pelican-Namen gültig und eindeutig", () => {
    const taken = new Set(["admin-lostevo", "max"]);
    expect(sanitizeUsername("Admin.Lostevo", taken)).toBe("admin-lostevo-2");
    expect(sanitizeUsername("Jörg Müller", taken)).toBe("jorg-muller");
    expect(sanitizeUsername("jo", taken)).toBe("jo-imp");
    expect(sanitizeUsername("__x", taken)).toBe("x-imp");
    expect(sanitizeUsername("a".repeat(40), new Set(["a".repeat(32)]))).toBe(`${"a".repeat(30)}-2`);
  });

  it("liest die Ausgabe von SELECT email, password", () => {
    const hash = `$2y$10$${"a".repeat(53)}`;
    const { hashes, invalidLines } = parsePasswordHashes(
      [
        "email\tpassword",
        `Max@Player.example\t${hash}`,
        `| jo@player.example | ${hash} |`,
        "kaputt@example.com\tnichtbcrypt",
        "",
      ].join("\n"),
    );
    expect(Object.fromEntries(hashes)).toEqual({ "max@player.example": hash, "jo@player.example": hash });
    expect(invalidLines).toBe(1);
  });
});

describe("Vorschau des Imports", () => {
  it("wählt eindeutige Zuordnungen vor", async () => {
    const data = await snapshot();
    const choices = defaultChoices(data, context());
    expect(choices.nodes).toEqual({ "1": "node-1" });
    expect(choices.eggs).toEqual({
      "3": { mode: "existing", eggId: "egg-gmod" },
      "7": { mode: "import" },
      "9": null,
    });
    expect(choices.servers).toEqual({ "11": true, "12": true, "13": true });
  });

  it("ordnet Nutzer, Eggs, Ports, Variablen und Rechte zu", async () => {
    const data = await snapshot();
    const ctx = context();
    const choices: ImportChoices = {
      ...defaultChoices(data, ctx),
      servers: { "11": true, "12": true, "13": false },
    };
    const plan = buildImportPlan(data, ctx, choices, new Set(["max@player.example"]));

    expect(plan.users).toEqual([
      {
        pelicanId: 1,
        email: "admin@lostevo.example",
        username: "admin",
        existingUserId: "u-admin",
        hasPasswordHash: false,
        pelicanRootAdmin: true,
      },
      {
        pelicanId: 2,
        email: "max@player.example",
        username: "spieler_max",
        existingUserId: null,
        hasPasswordHash: true,
        pelicanRootAdmin: false,
      },
      {
        pelicanId: 3,
        email: "jo@player.example",
        username: "jo-imp",
        existingUserId: null,
        hasPasswordHash: false,
        pelicanRootAdmin: false,
      },
    ]);

    const gmod = plan.servers.find((server) => server.pelicanId === 11);
    expect(gmod).toMatchObject({
      uuid: PELICAN_FIXTURE_SERVERS.gmod,
      shortId: "1a7c3e9b",
      nodeId: "node-1",
      image: "ghcr.io/parkervcp/games:source",
      limits: {
        memory: 8192,
        swap: 0,
        disk: 51200,
        io: 500,
        cpu: 400,
        threads: null,
        oomKiller: true,
        databaseLimit: 2,
        allocationLimit: 3,
        backupLimit: 5,
      },
      variables: { SRCDS_MAP: "rp_downtown_v4c_v2", MAX_PLAYERS: "64", GAMEMODE: "darkrp" },
      errors: [],
    });
    expect(gmod?.allocations).toEqual([
      {
        ip: "0.0.0.0",
        port: 27015,
        alias: "gmod.lostevo.example",
        notes: null,
        primary: true,
        existingId: "alloc-27015",
      },
      { ip: "0.0.0.0", port: 27005, alias: null, notes: "Client-Port", primary: false, existingId: null },
    ]);
    expect(gmod?.warnings).toEqual([
      { code: "variable_unknown", env: "OLD_SETTING" },
      { code: "permission_unknown", user: "spieler_max", permissions: ["plugin.custom"] },
    ]);
    expect(gmod?.subusers[0]?.permissions).toContain("control.console.write");

    // Valheim: Port 2456 gehört hier schon einem anderen Server
    const valheim = plan.servers.find((server) => server.pelicanId === 12);
    expect(valheim?.errors).toEqual([{ code: "allocation_taken", ip: "0.0.0.0", port: 2456 }]);
    expect(valheim?.limits).toMatchObject({ swap: -1, io: 500, threads: "0-1", oomKiller: false });
    expect(valheim?.variables).toEqual({ SERVER_NAME: "Lostevo Valheim", WORLD: "Dedicated" });
    expect(valheim?.warnings).toContainEqual({ code: "suspended" });
    expect(valheim?.externalId).toBe("shop-4711");
    expect(plan.ready).toBe(false);

    const eggs = Object.fromEntries(plan.eggs.map((egg) => [egg.pelicanId, egg]));
    expect(eggs[3]).toMatchObject({ targetName: "Source Engine / Garry's Mod", usedBy: 1 });
    expect(eggs[7]).toMatchObject({
      choice: { mode: "import" },
      envNames: ["SERVER_NAME", "WORLD"],
      usedBy: 1,
    });
    expect(eggs[9]).toMatchObject({ choice: null, exportError: "HTTP 500", usedBy: 0 });

    // Ohne den Konflikt ist der Plan bereit
    const free = context({
      nodes: [{ id: "node-1", name: "node1", fqdn: "x", allocations: [] }],
    });
    expect(buildImportPlan(data, free, choices).ready).toBe(true);
  });

  it("meldet fehlende Zuordnungen und bereits übernommene Server", async () => {
    const data = await snapshot();
    const ctx = context({ servers: [{ uuid: PELICAN_FIXTURE_SERVERS.gmod, shortId: "1a7c3e9b" }] });
    const plan = buildImportPlan(data, ctx, {
      nodes: { "1": null },
      eggs: {
        "3": { mode: "existing", eggId: "gibt-es-nicht" },
        "7": { mode: "import" },
        "9": { mode: "import" },
      },
      servers: { "11": true, "12": false, "13": true },
    });
    const codes = (id: number) =>
      plan.servers.find((server) => server.pelicanId === id)?.errors.map((issue) => issue.code);
    expect(codes(11)).toEqual(["node_unmapped", "egg_unmapped", "uuid_taken"]);
    expect(codes(13)).toEqual(["node_unmapped", "egg_export_failed"]);
    expect(plan.users.map((user) => user.pelicanId)).toEqual([1, 2]);
    expect(defaultChoices(data, ctx).servers["11"]).toBe(false);
    expect(plan.ready).toBe(false);
  });
});
