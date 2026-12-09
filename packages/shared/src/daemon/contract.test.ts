import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  daemonLogListSchema,
  daemonLogPageSchema,
  daemonServerMetricsSchema,
  remoteActivitySchema,
  wsServerMessageSchema,
} from "./console";
import {
  daemonFileBatchSchema,
  daemonFileJobListSchema,
  daemonFileListSchema,
  daemonUploadStateSchema,
} from "./files";
import { daemonImportStatusSchema } from "./imports";
import { daemonUpdateInfoSchema } from "./updates";
import {
  daemonTransferSendSchema,
  daemonTransferStatusSchema,
  remoteTransferResultSchema,
} from "./transfers";
import { daemonBackupJobListSchema, remoteBackupResultSchema, remoteRestoreResultSchema } from "./backups";
import { applyRefreshedParams } from "../backups/targets";
import { DAEMON_API_VERSION, daemonMetricsSchema, daemonSystemSchema } from "./protocol";
import {
  daemonInstallLogSchema,
  daemonServerConfigSchema,
  daemonServerDetailSchema,
  daemonServerListSchema,
  daemonServerStateSchema,
  remoteCrashSchema,
  remoteGitSyncSchema,
} from "./servers";

/** Antworten des Go-Daemons, erzeugt von daemon/internal/api/api_test.go (make contract). */
function contract(name: string): unknown {
  const path = fileURLToPath(new URL(`../../../../daemon/testdata/contract/${name}.json`, import.meta.url));
  return JSON.parse(readFileSync(path, "utf8"));
}

describe("Vertrag mit dem Go-Daemon", () => {
  it("Backup-Aufträge und Meldungen passen zu den Schemas", () => {
    const jobs = daemonBackupJobListSchema.parse(contract("backup-jobs")).jobs;
    expect(jobs[0]?.kind).toBe("create");
    const result = remoteBackupResultSchema.parse(contract("backup-result"));
    expect(result.checksum).toMatch(/^sha256:/);
    const refreshed = applyRefreshedParams(
      { type: "dropbox", clientId: "id", clientSecret: "", token: "", account: "", folder: "" },
      result.params,
    );
    expect(refreshed?.type === "dropbox" && JSON.parse(refreshed.token)).toMatchObject({
      access_token: "neu",
    });
    expect(remoteBackupResultSchema.parse(contract("backup-result-failed")).successful).toBe(false);
    expect(remoteRestoreResultSchema.parse(contract("backup-restore-result")).skipped).toBe(1);
  });

  it("GET /api/system passt zum Schema", () => {
    const system = daemonSystemSchema.parse(contract("system"));
    expect(system.apiVersion).toBe(DAEMON_API_VERSION);
  });

  it("GET /api/metrics passt zum Schema", () => {
    const metrics = daemonMetricsSchema.parse(contract("metrics"));
    expect(metrics.samples.length).toBeGreaterThan(0);
  });

  it("Server-Konfiguration, die der Daemon annimmt, passt zum Schema des Panels", () => {
    const config = daemonServerConfigSchema.parse(contract("server-config"));
    expect(config.fileDenylist).toEqual(["*.secret", "/config/locked.cfg"]);
    expect(config.stop).toEqual({ type: "command", value: "stop" });
    expect(config.git?.[0]).toMatchObject({
      repository: "lostevo/mein-addon",
      source: "gmod-server-files",
      clean: true,
    });
  });

  it("Server-Antworten passen zu den Schemas", () => {
    expect(daemonServerStateSchema.parse(contract("server-state")).state).toBe("offline");
    expect(daemonServerListSchema.parse(contract("server-list")).servers).toHaveLength(1);
    const detail = daemonServerDetailSchema.parse(contract("server-detail"));
    expect(detail.state).toBe("running");
    expect(detail.console.length).toBeGreaterThan(0);
    expect(daemonInstallLogSchema.parse(contract("server-install-log")).running).toBe(false);
  });

  it("WebSocket-Nachrichten passen zum Schema", () => {
    const messages = wsServerMessageSchema.array().parse(contract("ws-messages"));
    expect(messages.map((message) => message.type)).toEqual([
      "ready",
      "ready",
      "console",
      "install",
      "status",
      "stats",
      "auth_ok",
      "token_expiring",
      "error",
    ]);
    const blind = messages[1];
    expect(blind?.type === "ready" && blind.console).toBeNull();
  });

  it("Konsolen-Logs und Minutenwerte passen zu den Schemas", () => {
    expect(daemonLogListSchema.parse(contract("server-logs")).files[0]?.date).toBe("2026-12-05");
    const page = daemonLogPageSchema.parse(contract("server-log-page"));
    expect(page.matches).toBe(page.lines.length);
    const metrics = daemonServerMetricsSchema.parse(contract("server-metrics"));
    expect(Object.values(metrics.servers)[0]?.[0]?.cpu).toBe(37.5);
  });

  it("Aktivitäten, die der Daemon meldet, nimmt das Panel an", () => {
    const body = remoteActivitySchema.parse(contract("remote-activity"));
    expect(body.events[0]?.properties).toEqual({ command: "say hallo" });
    expect(body.events.map((event) => event.event)).toContain("server:sftp.create-directory");
  });

  it("Datei-Antworten passen zu den Schemas", () => {
    const list = daemonFileListSchema.parse(contract("file-list"));
    expect(list.path).toBe("/");
    expect(list.entries.find((entry) => entry.name === "app.secret")?.denied).toBe(true);
    expect(list.entries[0]?.type).toBe("directory");
    const batch = daemonFileBatchSchema.parse(contract("file-batch"));
    expect(batch.results.map((result) => result.error?.error ?? null)).toEqual([
      null,
      "file_not_found",
      "file_denied",
    ]);
    const jobs = daemonFileJobListSchema.parse(contract("file-jobs"));
    expect(jobs.jobs.map((job) => job.status)).toEqual(["running", "completed", "failed"]);
    const states = daemonUploadStateSchema.array().parse(contract("upload-states"));
    expect(states[1]?.entry?.name).toBe("map.bsp");
  });

  it("Import-Status aus Pelican passt zum Schema", () => {
    const none = daemonImportStatusSchema.parse(contract("import-status-none"));
    expect(none.state).toBe("none");
    expect(none.source.exists).toBe(true);
    const imported = daemonImportStatusSchema.parse(contract("import-status-imported"));
    expect(imported).toMatchObject({ state: "imported", direction: "import", method: "rename" });
  });

  it("Transfer-Zustand, Auftrag und Meldung passen zu den Schemas", () => {
    expect(daemonTransferStatusSchema.parse(contract("transfer-status"))).toMatchObject({
      direction: "outgoing",
      state: "sending",
      done: 1024,
      total: 4096,
    });
    expect(daemonTransferStatusSchema.parse(contract("transfer-status-none")).state).toBe("none");
    expect(daemonTransferSendSchema.parse(contract("transfer-send")).backups).toHaveLength(1);
    expect(remoteTransferResultSchema.parse(contract("transfer-result")).successful).toBe(false);
    expect(daemonServerStateSchema.parse(contract("server-state")).transferring).toBe(false);
  });

  it("Daemon-Update", () => {
    const info = daemonUpdateInfoSchema.parse(contract("update-info"));
    expect(info.status.state).toBe("downloading");
    expect(info.available).toBe(true);
  });

  it("GitHub-Abgleich", () => {
    const sync = remoteGitSyncSchema.parse(contract("server-git"));
    expect(sync.results.map((result) => result.changed)).toEqual([true, false]);
    expect(sync.results[1]?.error).not.toBe("");
  });

  it("Absturzmeldung", () => {
    expect(remoteCrashSchema.parse(contract("server-crash"))).toMatchObject({
      oomKilled: true,
      restartIn: 30,
    });
  });
});
