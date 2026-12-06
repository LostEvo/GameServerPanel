/** Eingaben für die Daemon-Konfiguration. */
export interface NodeConfigInput {
  uuid: string;
  name: string;
  fqdn: string;
  scheme: "http" | "https";
  behindProxy: boolean;
  daemonPort: number;
  sftpPort: number;
  uploadSizeMb: number;
  tokenId: string;
  token: string;
  panelUrl: string;
}

export const NODE_CONFIG_PATH = "/etc/gsp/config.yml";

/**
 * Hinter einem Reverse-Proxy lauscht der Daemon nur lokal auf diesem Port; der Proxy (z. B. Caddy) nimmt
 * die Verbindungen auf dem öffentlichen Daemon-Port der Node an und leitet sie hierher weiter.
 */
export const DAEMON_PROXY_LISTEN = { host: "127.0.0.1", port: 8080 } as const;

/** YAML-Zeichenkette in doppelten Anführungszeichen, sicher für beliebige Werte. */
function quote(value: string): string {
  return JSON.stringify(value);
}

/**
 * TLS-Modus des Daemons:
 * - "acme": Der Daemon holt selbst ein Let's-Encrypt-Zertifikat für die FQDN (HTTPS, direkt erreichbar).
 * - "off": Der Daemon spricht HTTP – entweder weil die Node per HTTP angesprochen wird oder weil ein
 *   Reverse-Proxy davor TLS übernimmt.
 */
export function nodeTlsMode(input: Pick<NodeConfigInput, "scheme" | "behindProxy">): "acme" | "off" {
  return input.scheme === "https" && !input.behindProxy ? "acme" : "off";
}

/** Inhalt von /etc/gsp/config.yml für den Daemon dieser Node. */
export function renderNodeConfig(input: NodeConfigInput): string {
  const tls = nodeTlsMode(input);
  const listen = input.behindProxy ? DAEMON_PROXY_LISTEN : { host: "0.0.0.0", port: input.daemonPort };
  return [
    `# GameServerPanel-Daemon – ${NODE_CONFIG_PATH}`,
    `# Node: ${input.name.replace(/[\r\n]/g, " ")}`,
    "# Enthält den Zugangstoken der Node: nur für root lesbar ablegen (chmod 600).",
    `uuid: ${quote(input.uuid)}`,
    `token_id: ${quote(input.tokenId)}`,
    `token: ${quote(input.token)}`,
    `panel_url: ${quote(input.panelUrl)}`,
    "api:",
    ...(input.behindProxy
      ? [`  # Der Reverse-Proxy leitet ${input.fqdn}:${input.daemonPort} hierher weiter.`]
      : []),
    `  host: ${quote(listen.host)}`,
    `  port: ${listen.port}`,
    `  upload_limit_mb: ${input.uploadSizeMb}`,
    "  tls:",
    `    mode: ${JSON.stringify(tls)}`,
    ...(tls === "acme" ? [`    domain: ${quote(input.fqdn)}`] : []),
    "sftp:",
    `  port: ${input.sftpPort}`,
    "system:",
    '  data_directory: "/var/lib/gsp"',
    "",
  ].join("\n");
}
