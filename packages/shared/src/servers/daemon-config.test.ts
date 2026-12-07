import { describe, expect, it } from "vitest";
import {
  buildDaemonServerConfig,
  normalizeConfigFiles,
  normalizeFileDenylist,
  parseStopCommand,
  renderStartupPreview,
  startupDoneStrings,
  type ServerConfigSource,
} from "./daemon-config";

const source: ServerConfigSource = {
  uuid: "8f1c3c9e-5d4a-4b3c-9e2f-1a2b3c4d5e6f",
  suspended: false,
  image: "ghcr.io/parkervcp/yolks:java_21",
  startup: "java -Xmx{{SERVER_MEMORY}}M -jar {{SERVER_JARFILE}}",
  memory: 4096,
  swap: 0,
  disk: 10240,
  io: 500,
  cpu: 200,
  threads: " ",
  oomKiller: true,
  crashRestartEnabled: true,
  crashRestartMax: 3,
  allocation: { ip: "10.0.0.5", port: 25565 },
  allocations: [
    { ip: "10.0.0.5", port: 25565 },
    { ip: "10.0.0.5", port: 25575 },
  ],
  egg: {
    stopCommand: "stop",
    startupDetection: { done: ")! For help, type " },
    configFiles: {
      "server.properties": {
        parser: "properties",
        find: {
          "server-port": "{{server.allocations.default.port}}",
          "enable-query": true,
          "max-players": 20,
        },
      },
      "bungee.yml": { parser: "yaml", find: { "listeners[0].host": { "0.0.0.0": "x" } } },
      "broken.cfg": { parser: "toml", find: {} },
    },
    installContainer: "ghcr.io/parkervcp/installers:debian",
    installEntrypoint: "bash",
    installScript: "#!/bin/bash\r\necho hi\r\n",
    fileDenylist: ["*.secret", " config/locked.cfg ", "*.secret", "", 5],
  },
  variables: [{ envName: "SERVER_JARFILE", value: "server.jar" }],
};

describe("buildDaemonServerConfig", () => {
  it("baut eine gültige Konfiguration", () => {
    const config = buildDaemonServerConfig(source);
    expect(config.environment).toEqual({ SERVER_JARFILE: "server.jar" });
    expect(config.stop).toEqual({ type: "command", value: "stop" });
    expect(config.startupDone).toEqual([")! For help, type "]);
    expect(config.limits.threads).toBeNull();
    expect(config.fileDenylist).toEqual(["*.secret", "config/locked.cfg"]);
    expect(config.allocations.mappings).toEqual([
      { ip: "10.0.0.5", port: 25565 },
      { ip: "10.0.0.5", port: 25575 },
    ]);
    expect(config.install.script).toBe("#!/bin/bash\necho hi\n");
    expect(config.configFiles).toEqual([
      {
        path: "server.properties",
        parser: "properties",
        replace: [
          { match: "server-port", value: "{{server.allocations.default.port}}" },
          { match: "enable-query", value: "true" },
          { match: "max-players", value: "20" },
        ],
      },
      { path: "bungee.yml", parser: "yaml", replace: [] },
    ]);
  });

  it("lehnt ungültige Werte ab", () => {
    expect(() => buildDaemonServerConfig({ ...source, image: "kein image" })).toThrow();
    expect(() => buildDaemonServerConfig({ ...source, threads: "0-3;rm" })).toThrow();
  });
});

describe("Hilfsfunktionen", () => {
  it("Stoppbefehl", () => {
    expect(parseStopCommand("^C")).toEqual({ type: "signal", value: "SIGINT" });
    expect(parseStopCommand("sigterm")).toEqual({ type: "signal", value: "SIGTERM" });
    expect(parseStopCommand(" quit ")).toEqual({ type: "command", value: "quit" });
  });

  it("Datei-Sperrliste", () => {
    expect(normalizeFileDenylist(null)).toEqual([]);
    expect(normalizeFileDenylist({ a: 1 })).toEqual([]);
    expect(normalizeFileDenylist(Array.from({ length: 300 }, (_, i) => `f${i}`))).toHaveLength(200);
    expect(normalizeFileDenylist(["x".repeat(256), "ok"])).toEqual(["ok"]);
  });

  it("Starterkennung", () => {
    expect(startupDoneStrings({ done: ["a", "", 3, "b"] })).toEqual(["a", "b"]);
    expect(startupDoneStrings({})).toEqual([]);
    expect(startupDoneStrings(null)).toEqual([]);
  });

  it("meldet übersprungene Einträge", () => {
    expect(normalizeConfigFiles(source.egg.configFiles).skipped).toEqual([
      "bungee.yml: listeners[0].host",
      "broken.cfg",
    ]);
  });

  it("Vorschau des Startbefehls", () => {
    expect(
      renderStartupPreview("run -p {{SERVER_PORT}} -m {{SERVER_MEMORY}} {{FOO}} {{UNKNOWN}}", {
        memory: 1024,
        ip: "1.2.3.4",
        port: 27015,
        environment: { FOO: "bar" },
      }),
    ).toBe("run -p 27015 -m 1024 bar {{UNKNOWN}}");
  });
});
