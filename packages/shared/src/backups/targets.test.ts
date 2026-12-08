import { describe, expect, it } from "vitest";
import {
  applyRefreshedParams,
  backupTargetConfigSchema,
  backupTargetReady,
  mergeBackupTargetSecrets,
  toDaemonBackupTarget,
  type BackupTargetConfig,
} from "./targets";

const token = JSON.stringify({
  access_token: "a",
  token_type: "Bearer",
  refresh_token: "r",
  expiry: "2026-12-08T10:00:00Z",
});

describe("Backup-Ziele", () => {
  it("prüft S3 und baut Bucket und Ordner zum Pfad zusammen", () => {
    const config = backupTargetConfigSchema.parse({
      type: "s3",
      provider: "Other",
      endpoint: "https://fsn1.your-objectstorage.com",
      region: "fsn1",
      bucket: "gsp-backups",
      folder: "/panel//server/",
      accessKeyId: "AKIA",
      secretAccessKey: "geheim",
    });
    expect(toDaemonBackupTarget(config)).toEqual({
      type: "s3",
      path: "gsp-backups/panel/server",
      params: {
        provider: "Other",
        access_key_id: "AKIA",
        secret_access_key: "geheim",
        no_check_bucket: "true",
        region: "fsn1",
        endpoint: "https://fsn1.your-objectstorage.com",
      },
    });
  });

  it("verlangt bei S3 außer AWS einen Endpunkt und lehnt ungültige Buckets und Ordner ab", () => {
    const base = {
      type: "s3",
      provider: "Minio",
      endpoint: "",
      region: "",
      bucket: "ok-bucket",
      folder: "",
      accessKeyId: "a",
      secretAccessKey: "b",
    };
    expect(backupTargetConfigSchema.safeParse(base).success).toBe(false);
    expect(backupTargetConfigSchema.safeParse({ ...base, provider: "AWS" }).success).toBe(true);
    expect(backupTargetConfigSchema.safeParse({ ...base, provider: "AWS", bucket: "Gross" }).success).toBe(
      false,
    );
    expect(backupTargetConfigSchema.safeParse({ ...base, provider: "AWS", folder: "a/../b" }).success).toBe(
      false,
    );
  });

  it("SFTP braucht Passwort oder Schlüssel und führt keine Befehle auf dem Ziel aus", () => {
    const base = {
      type: "sftp",
      host: "backup.example.com",
      port: "23",
      user: "u1",
      password: "",
      privateKey: "",
      folder: "gsp",
    };
    expect(backupTargetConfigSchema.safeParse(base).success).toBe(false);
    expect(backupTargetConfigSchema.safeParse({ ...base, privateKey: "kein schlüssel" }).success).toBe(false);
    const config = backupTargetConfigSchema.parse({ ...base, password: "pw" });
    expect(toDaemonBackupTarget(config)).toEqual({
      type: "sftp",
      path: "gsp",
      params: {
        host: "backup.example.com",
        port: "23",
        user: "u1",
        pass: "pw",
        shell_type: "none",
        disable_hashcheck: "true",
      },
    });
  });

  it("OAuth-Ziele sind erst nach dem Verbinden nutzbar", () => {
    const onedrive: BackupTargetConfig = {
      type: "onedrive",
      clientId: "c",
      clientSecret: "s",
      token: "",
      account: "",
      folder: "gsp",
      driveId: "",
      driveType: "",
    };
    expect(backupTargetReady(onedrive)).toBe(false);
    const connected = { ...onedrive, token, driveId: "d1", driveType: "personal" as const };
    expect(backupTargetReady(connected)).toBe(true);
    expect(toDaemonBackupTarget(connected).params).toMatchObject({
      drive_id: "d1",
      drive_type: "personal",
      token,
    });
    expect(
      toDaemonBackupTarget({
        type: "gdrive",
        clientId: "c",
        clientSecret: "s",
        token,
        account: "",
        folder: "",
      }).params.scope,
    ).toBe("drive.file");
  });

  it("übernimmt leere Geheimnisse und die Verbindung beim Bearbeiten", () => {
    const previous: BackupTargetConfig = {
      type: "dropbox",
      clientId: "app",
      clientSecret: "alt",
      token,
      account: "a@example.com",
      folder: "",
    };
    expect(
      mergeBackupTargetSecrets({ type: "dropbox", clientId: "app", clientSecret: "", folder: "x" }, previous),
    ).toEqual({
      type: "dropbox",
      clientId: "app",
      clientSecret: "alt",
      token,
      account: "a@example.com",
      folder: "x",
    });
    // Andere App: neu verbinden
    expect(
      mergeBackupTargetSecrets({ type: "dropbox", clientId: "neu", clientSecret: "" }, previous),
    ).toMatchObject({
      token: "",
      account: "",
    });
    // Anderer Typ: nichts übernehmen
    expect(mergeBackupTargetSecrets({ type: "gdrive", clientId: "app" }, previous)).toEqual({
      type: "gdrive",
      clientId: "app",
    });
  });

  it("nimmt vom Daemon nur gültige, neue Tokens an", () => {
    const config: BackupTargetConfig = {
      type: "gdrive",
      clientId: "c",
      clientSecret: "s",
      token,
      account: "",
      folder: "",
    };
    expect(applyRefreshedParams(config, { token })).toBeNull();
    expect(applyRefreshedParams(config, { token: "kaputt" })).toBeNull();
    expect(applyRefreshedParams(config, { client_id: "böse" })).toBeNull();
    const next = JSON.stringify({ access_token: "b", refresh_token: "r" });
    expect(applyRefreshedParams(config, { token: next, client_id: "böse" })).toEqual({
      ...config,
      token: next,
    });
    expect(applyRefreshedParams({ type: "local" }, { token: next })).toBeNull();
  });
});
