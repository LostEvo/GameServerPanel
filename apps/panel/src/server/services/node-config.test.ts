import { describe, expect, it } from "vitest";
import { nodeTlsMode, renderNodeConfig } from "./node-config";

const input = {
  uuid: "6f1c3c8e-1f7b-4c35-9b0a-6f4f5b0d2c11",
  name: "Node 1",
  fqdn: "node1.lostevo.de",
  scheme: "https" as const,
  behindProxy: false,
  daemonPort: 8443,
  sftpPort: 2022,
  uploadSizeMb: 5120,
  tokenId: "abcd1234efgh5678",
  token: 'geheim"wert',
  panelUrl: "https://gsp.lostevo.de",
};

describe("renderNodeConfig", () => {
  it("erzeugt die Daemon-Konfiguration mit ACME bei direktem HTTPS", () => {
    const config = renderNodeConfig(input);
    expect(config).toContain('token: "geheim\\"wert"');
    expect(config).toContain('    mode: "acme"\n    domain: "node1.lostevo.de"');
    expect(config).toContain("  port: 8443");
    expect(config).toContain('panel_url: "https://gsp.lostevo.de"');
  });

  it("schaltet TLS hinter einem Proxy oder bei HTTP ab", () => {
    expect(nodeTlsMode({ scheme: "https", behindProxy: true })).toBe("off");
    expect(nodeTlsMode({ scheme: "http", behindProxy: false })).toBe("off");
    expect(renderNodeConfig({ ...input, behindProxy: true })).not.toContain("domain:");
  });

  it("lässt den Daemon hinter einem Proxy nur lokal lauschen", () => {
    const config = renderNodeConfig({ ...input, behindProxy: true, daemonPort: 443 });
    expect(config).toContain('  host: "127.0.0.1"\n  port: 8443\n');
    expect(config).toContain("node1.lostevo.de:443 hierher weiter");
    expect(renderNodeConfig(input)).toContain('  host: "0.0.0.0"\n  port: 8443\n');
  });
});
