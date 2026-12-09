import "server-only";
import type {
  ArchiveFormat,
  DaemonFileJob,
  FileSftpImportRequest,
  FileTransferToken,
  ServerPermission,
} from "@gsp/shared";
import {
  cancelDaemonFileJob,
  chmodDaemonFiles,
  compressDaemonFiles,
  copyDaemonFile,
  createDaemonFolder,
  daemonBaseUrl,
  decompressDaemonFile,
  deleteDaemonFiles,
  listDaemonFileJobs,
  listDaemonFiles,
  pullDaemonFile,
  sftpImportDaemonFiles,
  readDaemonFile,
  renameDaemonFiles,
  signDaemonToken,
  writeDaemonFile,
  type DaemonTarget,
} from "@gsp/shared/server";
import { logActivity, type ActivityEvent } from "../activity";
import { canServer, type ServerAccess } from "../auth/server-access";
import { db } from "../db";
import { env } from "../env";
import { getRequestMeta } from "../request";
import { daemonSigningKey } from "./console";
import { daemonTarget } from "./nodes";
import { toDaemonFailure, type DaemonFailure } from "./servers";

/** Laufzeit der Upload-Tokens; der Browser holt bei Ablauf ein neues und setzt den Upload fort. */
const UPLOAD_TOKEN_SECONDS = 15 * 60;
/** Download-Links gelten einmal und nur kurz. */
const DOWNLOAD_TOKEN_SECONDS = 60;

export type FileResult<T> =
  | { ok: true; data: T }
  | { ok: false; error: "not_found" }
  | { ok: false; error: "suspended" | "importing" | "transferring" }
  | { ok: false; error: "daemon"; failure: DaemonFailure };

interface FileServer {
  uuid: string;
  nodeUuid: string;
  baseUrl: string;
  target: DaemonTarget;
}

async function fileServer(
  access: ServerAccess,
): Promise<FileServer | "not_found" | "suspended" | "importing" | "transferring"> {
  const server = await db().server.findUnique({
    where: { id: access.server.id },
    select: { uuid: true, status: true, node: true },
  });
  if (!server) {
    return "not_found";
  }
  if (server.status === "suspended") {
    return "suspended";
  }
  // Die Dateien liegen noch in Pelican oder werden gerade verschoben
  if (server.status === "importing") {
    return "importing";
  }
  // Der Server zieht auf eine andere Node um; Änderungen gingen dabei verloren
  if (server.status === "transferring") {
    return "transferring";
  }
  return {
    uuid: server.uuid,
    nodeUuid: server.node.uuid,
    baseUrl: daemonBaseUrl(server.node),
    target: daemonTarget(server.node),
  };
}

/** Führt eine Daemon-Anfrage aus und protokolliert sie bei Erfolg (falls ein Ereignis angegeben ist). */
async function run<T>(
  access: ServerAccess,
  call: (server: FileServer) => Promise<T>,
  activity?: { event: ActivityEvent; properties: Record<string, string | number | string[]> },
): Promise<FileResult<T>> {
  const server = await fileServer(access);
  if (server === "not_found") {
    return { ok: false, error: "not_found" };
  }
  if (server === "suspended" || server === "importing" || server === "transferring") {
    return { ok: false, error: server };
  }
  let data: T;
  try {
    data = await call(server);
  } catch (error) {
    return { ok: false, error: "daemon", failure: toDaemonFailure(error) };
  }
  if (activity) {
    const meta = await getRequestMeta();
    await logActivity({
      event: activity.event,
      actorId: access.current.user.id,
      serverId: access.server.id,
      ip: meta.ip,
      properties: activity.properties,
    });
  }
  return { ok: true, data };
}

/** "/a/b" für Pfade im Protokoll; der Daemon arbeitet mit beiden Schreibweisen. */
function display(path: string): string {
  const trimmed = path.replace(/^\/+|\/+$/g, "");
  return trimmed === "" || trimmed === "." ? "/" : `/${trimmed}`;
}

/** Nur Ergebnisse ohne Fehler kommen ins Protokoll. */
function succeeded(results: readonly { path: string; error: unknown }[]): string[] {
  return results.filter((entry) => entry.error === null).map((entry) => display(entry.path));
}

export const listFiles = (access: ServerAccess, path: string) =>
  run(access, (server) => listDaemonFiles(server.target, server.uuid, path));

export const readFile = (access: ServerAccess, path: string) =>
  run(access, (server) => readDaemonFile(server.target, server.uuid, path));

export const writeFile = (access: ServerAccess, path: string, content: string) =>
  run(access, (server) => writeDaemonFile(server.target, server.uuid, path, content), {
    event: "server:file.write",
    properties: { path: display(path) },
  });

export const createFolder = (access: ServerAccess, path: string) =>
  run(access, (server) => createDaemonFolder(server.target, server.uuid, path), {
    event: "server:file.create-directory",
    properties: { path: display(path) },
  });

export async function renameFiles(access: ServerAccess, items: readonly { from: string; to: string }[]) {
  const result = await run(access, (server) => renameDaemonFiles(server.target, server.uuid, items));
  if (result.ok) {
    const done = result.data.results.filter((entry) => entry.error === null).map((entry) => entry.path);
    const moved = items
      .filter((item) => done.includes(item.from))
      .map((item) => `${display(item.from)} → ${display(item.to)}`);
    if (moved.length > 0) {
      await record(access, "server:file.rename", { files: moved.slice(0, 50), count: moved.length });
    }
  }
  return result;
}

export const copyFile = (access: ServerAccess, from: string, to: string) =>
  run(access, (server) => copyDaemonFile(server.target, server.uuid, from, to), {
    event: "server:file.copy",
    properties: { from: display(from), to: display(to) },
  });

export async function deleteFiles(access: ServerAccess, paths: readonly string[]) {
  const result = await run(access, (server) => deleteDaemonFiles(server.target, server.uuid, paths));
  if (result.ok) {
    const deleted = succeeded(result.data.results);
    if (deleted.length > 0) {
      await record(access, "server:file.delete", { files: deleted.slice(0, 50), count: deleted.length });
    }
  }
  return result;
}

export async function chmodFiles(access: ServerAccess, items: readonly { path: string; mode: string }[]) {
  const result = await run(access, (server) => chmodDaemonFiles(server.target, server.uuid, items));
  if (result.ok) {
    const changed = succeeded(result.data.results);
    if (changed.length > 0) {
      await record(access, "server:file.chmod", {
        files: changed.slice(0, 50),
        count: changed.length,
        mode: items[0]?.mode ?? "",
      });
    }
  }
  return result;
}

export const compressFiles = (
  access: ServerAccess,
  root: string,
  files: readonly string[],
  format: ArchiveFormat,
) =>
  run(access, (server) => compressDaemonFiles(server.target, server.uuid, root, files, format), {
    event: "server:file.compress",
    properties: { directory: display(root), files: files.slice(0, 50), format },
  });

export const decompressFile = (access: ServerAccess, path: string, destination: string) =>
  run(access, (server) => decompressDaemonFile(server.target, server.uuid, path, destination), {
    event: "server:file.decompress",
    properties: { path: display(path), destination: display(destination) },
  });

export const pullFile = (access: ServerAccess, url: string, directory: string, name: string) =>
  run(access, (server) => pullDaemonFile(server.target, server.uuid, url, directory, name), {
    event: "server:file.pull",
    properties: { url, directory: display(directory) },
  });

/** Admins (servers.manage) dürfen auch Ziele im lokalen Netz angeben, z. B. ein altes Panel nebenan. */
export const sftpImportFiles = (access: ServerAccess, request: FileSftpImportRequest) =>
  run(
    access,
    (server) =>
      sftpImportDaemonFiles(server.target, server.uuid, {
        ...request,
        allowPrivate: access.current.adminPermissions.includes("servers.manage"),
      }),
    {
      event: "server:file.sftp-import",
      properties: {
        source: `${request.username}@${request.host}:${request.port}${request.path ? `/${request.path.replace(/^\/+/, "")}` : ""}`,
        directory: display(request.directory),
      },
    },
  );

export const listFileJobs = (access: ServerAccess): Promise<FileResult<DaemonFileJob[]>> =>
  run(access, (server) => listDaemonFileJobs(server.target, server.uuid));

export const cancelFileJob = (access: ServerAccess, id: string) =>
  run(access, (server) => cancelDaemonFileJob(server.target, server.uuid, id));

async function record(
  access: ServerAccess,
  event: ActivityEvent,
  properties: Record<string, string | number | string[]>,
): Promise<void> {
  const meta = await getRequestMeta();
  await logActivity({
    event,
    actorId: access.current.user.id,
    serverId: access.server.id,
    ip: meta.ip,
    properties,
  });
}

/**
 * Token, mit dem der Browser direkt beim Daemon hochlädt. Es gilt nur für diesen Ordner (und Unterordner);
 * Überschreiben bestehender Dateien erlaubt der Daemon nur mit file.update.
 */
export async function issueUploadToken(
  access: ServerAccess,
  directory: string,
): Promise<FileResult<FileTransferToken>> {
  const permissions = (["file.create", "file.update"] as const satisfies readonly ServerPermission[]).filter(
    (permission) => canServer(access, permission),
  );
  return issueTransferToken(access, "upload", display(directory), permissions, UPLOAD_TOKEN_SECONDS);
}

/** Einmal-Link zum Herunterladen einer Datei; der Daemon protokolliert den Abruf. */
export async function issueDownloadToken(
  access: ServerAccess,
  path: string,
): Promise<FileResult<FileTransferToken>> {
  return issueTransferToken(access, "download", display(path), ["file.read-content"], DOWNLOAD_TOKEN_SECONDS);
}

async function issueTransferToken(
  access: ServerAccess,
  purpose: "upload" | "download",
  path: string,
  permissions: readonly string[],
  lifetimeSeconds: number,
): Promise<FileResult<FileTransferToken>> {
  const server = await fileServer(access);
  if (server === "not_found") {
    return { ok: false, error: "not_found" };
  }
  if (server === "suspended" || server === "importing" || server === "transferring") {
    return { ok: false, error: server };
  }
  const { token, claims } = signDaemonToken(daemonSigningKey(), {
    issuer: env().APP_URL,
    userId: access.current.user.id,
    nodeUuid: server.nodeUuid,
    serverUuid: server.uuid,
    permissions,
    purpose,
    path,
    lifetimeSeconds,
  });
  return {
    ok: true,
    data: {
      url: server.baseUrl,
      serverUuid: server.uuid,
      token,
      expiresAt: new Date(claims.exp * 1000).toISOString(),
    },
  };
}
