import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { INSTALL_TOKEN_PATTERN, nodeInstallCommand, renderNodeInstallScript } from "./node-script";

describe("Installationsskript für Nodes", () => {
  it("ist gültiges bash und enthält die Panel-Adresse sicher zitiert", () => {
    const script = renderNodeInstallScript("https://panel.example.de/it's");
    expect(script).toContain(`PANEL='https://panel.example.de/it'\\''s'`);
    execFileSync("bash", ["-n"], { input: script });
  });

  it("läuft erst nach dem vollständigen Lesen und ohne stdin", () => {
    const script = renderNodeInstallScript("https://panel.example.de");
    expect(script.trimEnd().endsWith('main "$@" </dev/null')).toBe(true);
    expect(script).toContain("PathExists=/var/lib/gsp/update/ready");
  });

  it("baut den Befehl mit Token", () => {
    const token = `gspi_${"a".repeat(32)}`;
    expect(INSTALL_TOKEN_PATTERN.test(token)).toBe(true);
    expect(nodeInstallCommand("https://panel.example.de", token)).toBe(
      `curl -fsSL 'https://panel.example.de/api/install/node' | sudo bash -s -- ${token}`,
    );
  });
});
