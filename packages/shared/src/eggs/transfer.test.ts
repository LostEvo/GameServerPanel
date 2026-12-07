import { describe, expect, it } from "vitest";
import { eggExportFilename, parseEggFile, toPelicanEgg, toPterodactylEgg } from "./transfer";

const ptdlV2 = {
  _comment: "DO NOT EDIT",
  meta: { version: "PTDL_v2", update_url: null },
  exported_at: "2024-01-01T00:00:00+00:00",
  name: "Garrys Mod",
  author: "parker@pterodactyl.io",
  description: "Sandbox",
  features: ["steam_disk_space"],
  docker_images: { "ghcr.io/parkervcp/games:source": "ghcr.io/parkervcp/games:source" },
  file_denylist: [],
  startup: "./srcds_run -game garrysmod -port {{SERVER_PORT}} +map {{SRCDS_MAP}}",
  config: {
    files: "{}",
    startup: '{\r\n    "done": "gameserver Steam ID"\r\n}',
    logs: "{}",
    stop: "quit",
  },
  scripts: {
    installation: {
      script: "#!/bin/bash\r\necho hi\r\n",
      container: "ghcr.io/parkervcp/installers:debian",
      entrypoint: "bash",
    },
  },
  variables: [
    {
      name: "Map",
      description: "Startkarte",
      env_variable: "SRCDS_MAP",
      default_value: "gm_flatgrass",
      user_viewable: true,
      user_editable: true,
      rules: "required|string|alpha_dash",
      field_type: "text",
    },
    {
      name: "Max Players",
      description: "",
      env_variable: "MAX_PLAYERS",
      default_value: 32,
      user_viewable: 1,
      user_editable: 0,
      rules: "required|integer|max:128",
    },
  ],
};

describe("parseEggFile", () => {
  it("liest PTDL_v2 und normalisiert Zeilenenden und config-Text", () => {
    const result = parseEggFile(JSON.stringify(ptdlV2));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.format).toBe("PTDL_v2");
    expect(result.egg.installScript).toBe("#!/bin/bash\necho hi\n");
    expect(result.egg.startupDetection).toEqual({ done: "gameserver Steam ID" });
    expect(result.egg.stopCommand).toBe("quit");
    expect(result.egg.uuid).toBeNull();
    expect(result.egg.variables[1]).toMatchObject({
      defaultValue: "32",
      userViewable: true,
      userEditable: false,
      sort: 2,
    });
  });

  it("liest PTDL_v1 mit images-Liste", () => {
    const { docker_images: _, ...rest } = ptdlV2;
    const v1 = { ...rest, meta: { version: "PTDL_v1" }, images: ["quay.io/a/b:latest"] };
    const result = parseEggFile(JSON.stringify(v1));
    expect(result.ok && result.egg.dockerImages).toEqual({ "quay.io/a/b:latest": "quay.io/a/b:latest" });
  });

  it("liest Pelican mit Objekt-config, Regel-Listen, startup_commands und UUID", () => {
    const { startup: _, ...rest } = ptdlV2;
    const plcn = {
      ...rest,
      meta: { version: "PLCN_v3", update_url: "https://example.com/egg.json" },
      uuid: "8F1C3C9E-5D4A-4B3C-9E2F-1A2B3C4D5E6F",
      startup_commands: { Default: "./start.sh" },
      config: {
        files: {
          "server.properties": {
            parser: "properties",
            find: { "server-port": "{{server.allocations.default.port}}" },
          },
        },
        startup: { done: "Done" },
        logs: [],
        stop: "stop",
      },
      variables: [{ ...ptdlV2.variables[0], rules: ["required", "string"] }],
    };
    const result = parseEggFile(JSON.stringify(plcn));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.format).toBe("PLCN");
    expect(result.egg.uuid).toBe("8f1c3c9e-5d4a-4b3c-9e2f-1a2b3c4d5e6f");
    expect(result.egg.startup).toBe("./start.sh");
    expect(result.egg.configLogs).toEqual({});
    expect(result.egg.variables[0]?.rules).toBe("required|string");
    expect(result.egg.updateUrl).toBe("https://example.com/egg.json");
  });

  it("meldet Fehler mit Code", () => {
    expect(parseEggFile("{")).toEqual({ ok: false, error: { code: "invalid_json" } });
    expect(parseEggFile(JSON.stringify({ name: "x" }))).toMatchObject({
      ok: false,
      error: { code: "unknown_format" },
    });
    expect(parseEggFile(JSON.stringify({ ...ptdlV2, meta: { version: "XYZ" } }))).toMatchObject({
      ok: false,
      error: { code: "unknown_format", detail: "XYZ" },
    });
    expect(
      parseEggFile(
        JSON.stringify({ ...ptdlV2, variables: [{ ...ptdlV2.variables[0], env_variable: "SERVER_PORT" }] }),
      ),
    ).toMatchObject({ ok: false, error: { code: "reserved_env", detail: "SERVER_PORT" } });
    expect(parseEggFile(JSON.stringify({ ...ptdlV2, docker_images: {} }))).toMatchObject({
      ok: false,
      error: { code: "invalid", detail: "dockerImages" },
    });
    expect(
      parseEggFile(JSON.stringify({ ...ptdlV2, config: { ...ptdlV2.config, startup: "kein json" } })),
    ).toMatchObject({ ok: false, error: { code: "invalid", detail: "config.startup" } });
    expect(
      parseEggFile(JSON.stringify({ ...ptdlV2, variables: [ptdlV2.variables[0], ptdlV2.variables[0]] })),
    ).toMatchObject({ ok: false, error: { code: "invalid", detail: "variables" } });
    expect(parseEggFile("x".repeat(1024 * 1024 + 1))).toEqual({ ok: false, error: { code: "too_large" } });
  });
});

describe("Export", () => {
  const parsed = parseEggFile(JSON.stringify(ptdlV2));
  if (!parsed.ok) throw new Error("Testdaten ungültig");
  const egg = parsed.egg;
  const at = new Date("2026-01-02T03:04:05Z");

  it("PTDL_v2 lässt sich wieder einlesen (Rundlauf)", () => {
    const again = parseEggFile(JSON.stringify(toPterodactylEgg(egg, at)));
    expect(again.ok && again.egg).toEqual(egg);
  });

  it("Pelican lässt sich wieder einlesen und behält die UUID", () => {
    const uuid = "8f1c3c9e-5d4a-4b3c-9e2f-1a2b3c4d5e6f";
    const file = toPelicanEgg({ ...egg, uuid }, at);
    expect((file.variables as { rules: string[] }[])[0]?.rules).toEqual(["required", "string", "alpha_dash"]);
    const again = parseEggFile(JSON.stringify(file));
    expect(again.ok && again.egg).toEqual({ ...egg, uuid });
  });

  it("baut Dateinamen", () => {
    expect(eggExportFilename("Garry's Mod (TTT)")).toBe("egg-garry-s-mod-ttt.json");
    expect(eggExportFilename("Über Ärger")).toBe("egg-uber-arger.json");
    expect(eggExportFilename("!!!")).toBe("egg-export.json");
  });
});
