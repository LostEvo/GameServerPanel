/**
 * Eine kleine Pelican-Installation im Antwortformat der Application-API, für Tests und die
 * Browser-Tests (e2e/fake-pelican). Inhalt:
 * - drei Nutzer (ein Admin mit Punkt im Namen, ein Spieler, ein Nutzer mit zu kurzem Namen)
 * - eine Node, drei Eggs: Garry's Mod (gleiche UUID wie das mitgelieferte Egg), Valheim (nur als
 *   PLCN_v3-Export) und ein Egg, dessen Export scheitert
 * - drei Server: GMod mit zwei Ports, Variablen und Sub-User; Valheim im Format älterer Versionen
 *   (oom_disabled, io fehlt); ein Server mit dem kaputten Egg
 */

export const PELICAN_FIXTURE_KEY = "papp_fixtureKey0123456789abcdefghijklmnopqrstuvwxyz";

/** UUIDs der Server (die ersten acht Zeichen werden die Kurz-IDs hier). */
export const PELICAN_FIXTURE_SERVERS = {
  gmod: "1a7c3e9b-52d4-4e6f-9a01-3b2c4d5e6f70",
  valheim: "2b8d4fa0-63e5-4f70-8b12-4c3d5e6f7081",
  broken: "3c9e50b1-74f6-4081-9c23-5d4e6f708192",
} as const;

const GMOD_EGG_UUID = "f0cae62a-8879-4cb7-9c6e-ebadeb7709f1";

const timestamps = { created_at: "2025-03-01T10:00:00+00:00", updated_at: "2026-11-30T18:00:00+00:00" };

const users = [
  {
    id: 1,
    uuid: "aaaaaaaa-1111-4111-8111-111111111111",
    username: "Admin.Lostevo",
    email: "Admin@Lostevo.example",
    language: "de",
    root_admin: true,
    "2fa_enabled": false,
    ...timestamps,
  },
  {
    id: 2,
    uuid: "bbbbbbbb-2222-4222-8222-222222222222",
    username: "spieler_max",
    email: "max@player.example",
    language: "en",
    root_admin: false,
    "2fa_enabled": true,
    ...timestamps,
  },
  {
    id: 3,
    uuid: "cccccccc-3333-4333-8333-333333333333",
    username: "jo",
    email: "jo@player.example",
    language: "en",
    root_admin: false,
    "2fa_enabled": false,
    ...timestamps,
  },
];

const nodes = [
  {
    id: 1,
    uuid: "dddddddd-4444-4444-8444-444444444444",
    public: true,
    name: "Node 1",
    description: null,
    fqdn: "node1.lostevo.example",
    scheme: "https",
    behind_proxy: false,
    maintenance_mode: false,
    memory: 32768,
    memory_overallocate: 0,
    disk: 400000,
    disk_overallocate: 0,
    cpu: 0,
    cpu_overallocate: 0,
    upload_size: 1024,
    daemon_listen: 8080,
    daemon_sftp: 2022,
    daemon_base: "/var/lib/pelican/volumes",
    allocated_resources: { memory: 12288, disk: 90000, cpu: 0 },
    ...timestamps,
  },
];

const valheimExport = {
  _comment: "DO NOT EDIT: FILE GENERATED AUTOMATICALLY BY PANEL",
  meta: { version: "PLCN_v3", update_url: null },
  exported_at: "2026-12-01T12:00:00+00:00",
  name: "Valheim",
  author: "eggs@pelican.example",
  uuid: "9f0e1d2c-3b4a-4596-8778-695a4b3c2d1e",
  description: "Valheim Dedicated Server",
  icon: null,
  tags: ["steam"],
  features: [],
  docker_images: { Debian: "ghcr.io/parkervcp/games:valheim" },
  file_denylist: [],
  startup_commands: {
    Default: './valheim_server.x86_64 -name "{{SERVER_NAME}}" -port {{SERVER_PORT}} -world "{{WORLD}}"',
  },
  config: {
    files: {},
    startup: { done: "Game server connected" },
    logs: {},
    stop: "^C",
  },
  scripts: {
    installation: {
      script: "#!/bin/bash\necho install\n",
      container: "ghcr.io/parkervcp/installers:debian",
      entrypoint: "bash",
    },
  },
  variables: [
    {
      name: "Server Name",
      description: "Name in der Serverliste",
      env_variable: "SERVER_NAME",
      default_value: "Valheim",
      user_viewable: true,
      user_editable: true,
      rules: ["required", "string", "max:64"],
      sort: 1,
    },
    {
      name: "World",
      description: "Name der Welt",
      env_variable: "WORLD",
      default_value: "Dedicated",
      user_viewable: true,
      user_editable: true,
      rules: ["required", "string", "max:32"],
      sort: 2,
    },
  ],
};

const eggs = [
  {
    id: 3,
    uuid: GMOD_EGG_UUID,
    name: "Garry's Mod",
    author: "support@pterodactyl.io",
    description: "Garry's Mod",
    ...timestamps,
  },
  {
    id: 7,
    uuid: valheimExport.uuid,
    name: "Valheim",
    author: "eggs@pelican.example",
    description: "Valheim Dedicated Server",
    ...timestamps,
  },
  {
    id: 9,
    uuid: "0b1c2d3e-4f50-4617-8829-3a4b5c6d7e8f",
    name: "Kaputtes Egg",
    author: "eggs@pelican.example",
    description: null,
    ...timestamps,
  },
];

function allocation(id: number, port: number, extra: { alias?: string | null; notes?: string | null } = {}) {
  return {
    object: "allocation",
    attributes: {
      id,
      ip: "0.0.0.0",
      alias: extra.alias ?? null,
      port,
      notes: extra.notes ?? null,
      assigned: true,
    },
  };
}

function variable(env: string, value: string | null, fallback: string) {
  return {
    object: "server_variable",
    attributes: { env_variable: env, server_value: value, default_value: fallback, user_viewable: true },
  };
}

const servers = [
  {
    id: 11,
    external_id: null,
    uuid: PELICAN_FIXTURE_SERVERS.gmod,
    identifier: PELICAN_FIXTURE_SERVERS.gmod.slice(0, 8),
    name: "GMod DarkRP",
    description: "DarkRP-Server der Community",
    status: null,
    suspended: false,
    limits: {
      memory: 8192,
      swap: 0,
      disk: 51200,
      io: 500,
      cpu: 400,
      threads: null,
      oom_disabled: false,
      oom_killer: true,
    },
    feature_limits: { databases: 2, allocations: 3, backups: 5 },
    user: 1,
    node: 1,
    allocation: 101,
    egg: 3,
    container: {
      startup_command:
        "./srcds_run -game garrysmod -console -port {{SERVER_PORT}} +map {{SRCDS_MAP}} +maxplayers {{MAX_PLAYERS}}",
      image: "ghcr.io/parkervcp/games:source",
      installed: 1,
      environment: { SRCDS_MAP: "rp_downtown_v4c_v2", MAX_PLAYERS: "64" },
    },
    ...timestamps,
    relationships: {
      allocations: {
        object: "list",
        data: [
          allocation(102, 27005, { notes: "Client-Port" }),
          allocation(101, 27015, { alias: "gmod.lostevo.example" }),
        ],
      },
      variables: {
        object: "list",
        data: [
          variable("SRCDS_MAP", "rp_downtown_v4c_v2", "gm_flatgrass"),
          variable("MAX_PLAYERS", "64", "32"),
          variable("GAMEMODE", null, "darkrp"),
          variable("OLD_SETTING", "1", "0"),
        ],
      },
      subusers: {
        object: "list",
        data: [
          {
            object: "subuser",
            attributes: {
              id: 5,
              user_id: 2,
              server_id: 11,
              permissions: [
                "websocket.connect",
                "control.console",
                "control.start",
                "control.stop",
                "file.update",
                "settings.change-icon",
                "plugin.custom",
              ],
              ...timestamps,
            },
          },
        ],
      },
    },
  },
  {
    id: 12,
    external_id: "shop-4711",
    uuid: PELICAN_FIXTURE_SERVERS.valheim,
    identifier: PELICAN_FIXTURE_SERVERS.valheim.slice(0, 8),
    name: "Valheim",
    description: null,
    status: null,
    suspended: true,
    limits: { memory: 4096, swap: -1, disk: 20480, cpu: 200, threads: "0-1", oom_disabled: true },
    feature_limits: { databases: 0, allocations: 0, backups: 1 },
    user: 3,
    node: 1,
    allocation: 103,
    egg: 7,
    container: {
      startup_command:
        './valheim_server.x86_64 -name "{{SERVER_NAME}}" -port {{SERVER_PORT}} -world "{{WORLD}}"',
      image: "ghcr.io/parkervcp/games:valheim",
      installed: 1,
      environment: {},
    },
    ...timestamps,
    relationships: {
      allocations: { object: "list", data: [allocation(103, 2456)] },
      variables: {
        object: "list",
        data: [variable("SERVER_NAME", "Lostevo Valheim", "Valheim"), variable("WORLD", null, "Dedicated")],
      },
      subusers: { object: "list", data: [] },
    },
  },
  {
    id: 13,
    external_id: null,
    uuid: PELICAN_FIXTURE_SERVERS.broken,
    identifier: PELICAN_FIXTURE_SERVERS.broken.slice(0, 8),
    name: "Testserver",
    description: null,
    status: null,
    suspended: false,
    limits: { memory: 1024, swap: 0, disk: 2048, io: 500, cpu: 100, threads: null, oom_killer: true },
    feature_limits: { databases: 0, allocations: 0, backups: 0 },
    user: 2,
    node: 1,
    allocation: 104,
    egg: 9,
    container: {
      startup_command: "./start.sh",
      image: "ghcr.io/parkervcp/yolks:debian",
      installed: 1,
      environment: {},
    },
    ...timestamps,
    relationships: {
      allocations: { object: "list", data: [allocation(104, 30000)] },
      variables: { object: "list", data: [] },
      subusers: { object: "list", data: [] },
    },
  },
];

interface FixtureResponse {
  status: number;
  contentType: string;
  body: string;
}

function json(status: number, body: unknown): FixtureResponse {
  return { status, contentType: "application/json", body: JSON.stringify(body) };
}

function paginated(object: string, entries: object[], url: URL): FixtureResponse {
  const perPage = Math.max(1, Math.min(Number(url.searchParams.get("per_page") ?? 50) || 50, 100));
  const page = Math.max(1, Number(url.searchParams.get("page") ?? 1) || 1);
  const slice = entries.slice((page - 1) * perPage, page * perPage);
  return json(200, {
    object: "list",
    data: slice.map((entry) => ({ object, attributes: entry })),
    meta: {
      pagination: {
        total: entries.length,
        count: slice.length,
        per_page: perPage,
        current_page: page,
        total_pages: Math.ceil(entries.length / perPage),
        links: {},
      },
    },
  });
}

/**
 * Beantwortet eine Anfrage an die Application-API wie Pelican. Ohne passenden Bearer-Token: 401.
 * `pathAndQuery` ist z. B. "/api/application/servers?page=2&per_page=1".
 */
export function pelicanFixtureResponse(
  method: string,
  pathAndQuery: string,
  authorization: string | null,
  key = PELICAN_FIXTURE_KEY,
): FixtureResponse {
  const url = new URL(pathAndQuery, "http://pelican.invalid");
  if (authorization !== `Bearer ${key}`) {
    return json(401, {
      errors: [{ code: "AuthenticationException", status: "401", detail: "Unauthenticated." }],
    });
  }
  if (method !== "GET") {
    return json(405, { errors: [{ code: "MethodNotAllowedHttpException", status: "405" }] });
  }
  const path = url.pathname.replace(/\/+$/, "");
  switch (path) {
    case "/api/application/users":
      return paginated("user", users, url);
    case "/api/application/nodes":
      return paginated("node", nodes, url);
    case "/api/application/eggs":
      return paginated("egg", eggs, url);
    case "/api/application/servers":
      return paginated("server", servers, url);
    case `/api/application/eggs/7/export`:
      return { status: 200, contentType: "application/json", body: JSON.stringify(valheimExport, null, 4) };
    case `/api/application/eggs/9/export`:
      return json(500, { errors: [{ code: "HttpException", status: "500", detail: "Server Error" }] });
    case `/api/application/eggs/3/export`:
      return json(404, { errors: [{ code: "NotFoundHttpException", status: "404" }] });
    default:
      return json(404, { errors: [{ code: "NotFoundHttpException", status: "404" }] });
  }
}
