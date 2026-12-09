import { describe, expect, it } from "vitest";
import { fileSftpImportRequestSchema } from "./files";

const valid = {
  host: "panel.example.com",
  port: 5657,
  username: "max@example.com#a1b2c3d4",
  password: "geheim",
  privateKey: "",
  path: "/",
  hostKey: "",
  directory: "/",
};

describe("SFTP-Import", () => {
  it("nimmt Passwort oder Schlüssel und einen gültigen Fingerabdruck an", () => {
    expect(fileSftpImportRequestSchema.safeParse(valid).success).toBe(true);
    expect(
      fileSftpImportRequestSchema.safeParse({
        ...valid,
        password: "",
        privateKey: "-----BEGIN OPENSSH PRIVATE KEY-----\n…",
        hostKey: `SHA256:${"A".repeat(43)}`,
      }).success,
    ).toBe(true);
  });

  it("lehnt fehlende Zugangsdaten, falsche Hosts und Fingerabdrücke ab", () => {
    for (const invalid of [
      { ...valid, password: "" },
      { ...valid, host: "evil host" },
      { ...valid, host: "user@host" },
      { ...valid, port: 0 },
      { ...valid, hostKey: "MD5:aa" },
      { ...valid, directory: "relativ" },
    ]) {
      expect(fileSftpImportRequestSchema.safeParse(invalid).success).toBe(false);
    }
  });
});
