import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { DaemonManifest } from "../daemon/updates";
import { DAEMON_UPDATE_RETRY_MS } from "../updates";
import {
  nodeDaemonUpdateState,
  readDaemonManifest,
  readUpdaterFiles,
  type NodeUpdateFields,
} from "./daemon-updates";

const sha = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
const manifest: DaemonManifest = {
  version: "b78063d",
  binaries: { "linux-amd64": { name: "gsp-daemon-linux-amd64", sha256: sha, size: 18 } },
};

function node(fields: Partial<NodeUpdateFields>): NodeUpdateFields {
  return {
    daemonVersion: "8b5eba5",
    daemonApiVersion: 4,
    daemonUpdateVersion: null,
    daemonUpdateRequestedAt: null,
    daemonUpdateError: null,
    ...fields,
  };
}

describe("nodeDaemonUpdateState", () => {
  const now = new Date("2026-12-08T12:00:00Z");
  it("ordnet die Zustände zu", () => {
    expect(nodeDaemonUpdateState(node({ daemonVersion: null }), manifest, now)).toBe("unknown");
    expect(nodeDaemonUpdateState(node({ daemonVersion: "b78063d" }), manifest, now)).toBe("current");
    expect(nodeDaemonUpdateState(node({ daemonApiVersion: 3 }), manifest, now)).toBe("unsupported");
    expect(nodeDaemonUpdateState(node({}), manifest, now)).toBe("outdated");
    const requested = node({
      daemonUpdateVersion: "b78063d",
      daemonUpdateRequestedAt: new Date(now.getTime() - 60_000),
    });
    expect(nodeDaemonUpdateState(requested, manifest, now)).toBe("updating");
    expect(nodeDaemonUpdateState({ ...requested, daemonUpdateError: "kaputt" }, manifest, now)).toBe(
      "failed",
    );
    const old = {
      ...requested,
      daemonUpdateRequestedAt: new Date(now.getTime() - DAEMON_UPDATE_RETRY_MS - 1),
    };
    expect(nodeDaemonUpdateState(old, manifest, now)).toBe("outdated");
  });
});

describe("Dateien von deploy/update.sh", () => {
  it("liest Manifest und Zustand im Format des Skripts", async () => {
    const dir = await mkdtemp(join(tmpdir(), "gsp-update-"));
    await mkdir(join(dir, "daemon"));
    // Ausgaben von deploy/update.sh (siehe Test in docs/UPDATES.md)
    await writeFile(
      join(dir, "daemon", "manifest.json"),
      `{"version":"b78063d","binaries":{"linux-amd64":{"name":"gsp-daemon-linux-amd64","sha256":"${sha}","size":18},"linux-arm64":{"name":"gsp-daemon-linux-arm64","sha256":"${sha}","size":18}},"service":{"name":"gsp-daemon.service","sha256":"${sha}","size":1426}}\n`,
    );
    await writeFile(
      join(dir, "state.json"),
      '{"mode":"git","current":"8b5eba5","latest":"b78063d","updateAvailable":true,"behind":1,"commits":[{"sha":"b78063d","subject":"Testcommit"}],"checkedAt":"2026-12-08T21:07:14Z","error":null}\n',
    );
    await writeFile(
      join(dir, "status.json"),
      '{"id":"req2","action":"update","state":"failed","message":"Panel neu starten fehlgeschlagen (Exit-Code 3). Details im Protokoll.","from":"b78063d","to":"90e436f","startedAt":"2026-12-08T21:07:29Z","finishedAt":"2026-12-08T21:07:29Z"}\n',
    );
    await writeFile(join(dir, "updater.json"), '{"mode":"git","installedAt":"2026-12-08T21:00:00Z"}\n');
    expect((await readDaemonManifest(dir))?.service?.name).toBe("gsp-daemon.service");
    const files = await readUpdaterFiles(dir);
    expect(files.info?.mode).toBe("git");
    expect(files.state?.commits).toHaveLength(1);
    expect(files.status?.state).toBe("failed");
    expect(await readDaemonManifest(join(dir, "fehlt"))).toBeNull();
  });
});
