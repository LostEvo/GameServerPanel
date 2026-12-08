import { CONFIG_FILE_PARSERS } from "../eggs/definition";
import {
  daemonServerConfigSchema,
  STOP_SIGNALS,
  type DaemonConfigFile,
  type DaemonGitRepo,
  type DaemonServerConfig,
} from "../daemon/servers";

/** Daten aus Panel-Datenbank, aus denen die Daemon-Konfiguration entsteht. */
export interface ServerConfigSource {
  uuid: string;
  suspended: boolean;
  image: string;
  startup: string;
  memory: number;
  swap: number;
  disk: number;
  io: number;
  cpu: number;
  threads: string | null;
  oomKiller: boolean;
  crashRestartEnabled: boolean;
  crashRestartMax: number;
  allocation: { ip: string; port: number };
  allocations: readonly { ip: string; port: number }[];
  egg: {
    stopCommand: string;
    startupDetection: unknown;
    configFiles: unknown;
    installContainer: string;
    installEntrypoint: string;
    installScript: string;
    /** Json aus der Datenbank; ungültige Einträge werden verworfen */
    fileDenylist: unknown;
  };
  /** Wert je Egg-Variable (Serverwert, sonst Standardwert) */
  variables: readonly { envName: string; value: string }[];
  /** Verbundene GitHub-Repositories, Token schon entschlüsselt */
  git?: readonly DaemonGitRepo[];
}

/** Pterodactyl-Konvention: "^C" sendet SIGINT, Signalnamen werden als Signal geschickt, alles andere als Befehl. */
export function parseStopCommand(stop: string): DaemonServerConfig["stop"] {
  const value = stop.trim();
  if (value === "^C" || value === "^c") {
    return { type: "signal", value: "SIGINT" };
  }
  const signal = STOP_SIGNALS.find((name) => name === value.toUpperCase());
  if (signal) {
    return { type: "signal", value: signal };
  }
  return { type: "command", value };
}

/** "done" der Starterkennung: Text oder Liste von Texten. */
export function startupDoneStrings(startupDetection: unknown): string[] {
  if (typeof startupDetection !== "object" || startupDetection === null || Array.isArray(startupDetection)) {
    return [];
  }
  const done = (startupDetection as Record<string, unknown>).done;
  const list = Array.isArray(done) ? done : [done];
  return list
    .filter((entry): entry is string => typeof entry === "string")
    .map((entry) => entry.slice(0, 512))
    .filter((entry) => entry.length > 0)
    .slice(0, 20);
}

const parserSet: ReadonlySet<string> = new Set(CONFIG_FILE_PARSERS);

/**
 * Wandelt config.files eines Eggs ({ Pfad: { parser, find } }) in die Liste für den Daemon.
 * Unterstützt Text-, Zahl- und Wahrheitswerte; bedingte Ersetzungen (Objekte als Wert) werden übersprungen
 * und in `skipped` gemeldet.
 */
export function normalizeConfigFiles(configFiles: unknown): { files: DaemonConfigFile[]; skipped: string[] } {
  const files: DaemonConfigFile[] = [];
  const skipped: string[] = [];
  if (typeof configFiles !== "object" || configFiles === null || Array.isArray(configFiles)) {
    return { files, skipped };
  }
  for (const [path, spec] of Object.entries(configFiles as Record<string, unknown>)) {
    if (typeof spec !== "object" || spec === null) {
      skipped.push(path);
      continue;
    }
    const { parser, find } = spec as { parser?: unknown; find?: unknown };
    if (typeof parser !== "string" || !parserSet.has(parser) || typeof find !== "object" || find === null) {
      skipped.push(path);
      continue;
    }
    const replace: DaemonConfigFile["replace"] = [];
    for (const [match, value] of Object.entries(find as Record<string, unknown>)) {
      if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
        replace.push({ match, value: String(value) });
      } else {
        skipped.push(`${path}: ${match}`);
      }
    }
    files.push({ path, parser: parser as DaemonConfigFile["parser"], replace });
  }
  return { files, skipped };
}

/** Übernimmt nur gültige Muster (1–255 Zeichen, höchstens 200, ohne Duplikate). */
export function normalizeFileDenylist(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const patterns: string[] = [];
  for (const entry of value) {
    if (typeof entry !== "string") {
      continue;
    }
    const pattern = entry.trim();
    if (pattern.length === 0 || pattern.length > 255 || patterns.includes(pattern)) {
      continue;
    }
    patterns.push(pattern);
    if (patterns.length === 200) {
      break;
    }
  }
  return patterns;
}

/** Baut die Konfiguration, die das Panel dem Daemon schickt, und prüft sie gegen das Schema. */
export function buildDaemonServerConfig(source: ServerConfigSource): DaemonServerConfig {
  const environment: Record<string, string> = {};
  for (const variable of source.variables) {
    environment[variable.envName] = variable.value;
  }
  const mappings = [source.allocation, ...source.allocations].filter(
    (entry, index, list) =>
      list.findIndex((other) => other.ip === entry.ip && other.port === entry.port) === index,
  );
  return daemonServerConfigSchema.parse({
    uuid: source.uuid,
    suspended: source.suspended,
    image: source.image,
    startup: source.startup,
    environment,
    stop: parseStopCommand(source.egg.stopCommand),
    startupDone: startupDoneStrings(source.egg.startupDetection),
    configFiles: normalizeConfigFiles(source.egg.configFiles).files,
    limits: {
      memory: source.memory,
      swap: source.swap,
      disk: source.disk,
      io: source.io,
      cpu: source.cpu,
      threads: source.threads && source.threads.trim() !== "" ? source.threads.trim() : null,
      oomKiller: source.oomKiller,
    },
    allocations: {
      default: { ip: source.allocation.ip, port: source.allocation.port },
      mappings: mappings.map((entry) => ({ ip: entry.ip, port: entry.port })),
    },
    install: {
      image: source.egg.installContainer,
      entrypoint: source.egg.installEntrypoint,
      script: source.egg.installScript.replace(/\r\n?/g, "\n"),
    },
    crashRestart: { enabled: source.crashRestartEnabled, max: source.crashRestartMax },
    fileDenylist: normalizeFileDenylist(source.egg.fileDenylist),
    ...(source.git && source.git.length > 0 ? { git: source.git.map((repo) => ({ ...repo })) } : {}),
  } satisfies DaemonServerConfig);
}

/**
 * Startbefehl mit eingesetzten Werten, nur zur Anzeige. Der Server selbst bekommt die Platzhalter, damit
 * Variablenwerte nie als Shell-Code ausgewertet werden.
 */
export function renderStartupPreview(
  startup: string,
  values: { memory: number; ip: string; port: number; environment: Record<string, string> },
): string {
  const builtin: Record<string, string> = {
    SERVER_MEMORY: String(values.memory),
    SERVER_IP: values.ip,
    SERVER_PORT: String(values.port),
  };
  return startup.replace(/\{\{([A-Za-z_][A-Za-z0-9_]*)\}\}/g, (placeholder, name: string) => {
    return builtin[name] ?? values.environment[name] ?? placeholder;
  });
}
