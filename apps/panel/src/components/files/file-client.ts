import {
  daemonFileBatchSchema,
  daemonFileEntrySchema,
  daemonFileJobSchema,
  daemonFileListSchema,
  fileTransferTokenSchema,
  type ArchiveFormat,
  type DaemonFileBatch,
  type DaemonFileEntry,
  type DaemonFileJob,
  type DaemonFileList,
  type FileSftpImportRequest,
  type FileTransferToken,
} from "@gsp/shared";
import { z } from "zod";

/** Ergebnis einer Anfrage an /api/servers/{shortId}/files/…; `code` ist der Fehlercode für die Übersetzung. */
export type FileResponse<T> = { ok: true; data: T } | { ok: false; status: number; code: string };

const errorSchema = z.object({ error: z.string() });

/** Verbindung zwischen Browser und Panel-API für einen Server. */
export class FileClient {
  constructor(private readonly shortId: string) {}

  private async request<T>(
    method: "GET" | "POST",
    action: string,
    options: { query?: Record<string, string>; json?: unknown; text?: string; schema?: z.ZodType<T> },
  ): Promise<FileResponse<T>> {
    const query = options.query ? `?${new URLSearchParams(options.query).toString()}` : "";
    const headers: Record<string, string> = {};
    let body: string | undefined;
    if (options.text !== undefined) {
      headers["Content-Type"] = "text/plain; charset=utf-8";
      body = options.text;
    } else if (options.json !== undefined) {
      headers["Content-Type"] = "application/json";
      body = JSON.stringify(options.json);
    }
    let response: Response;
    try {
      response = await fetch(`/api/servers/${this.shortId}/files/${action}${query}`, {
        method,
        headers,
        body,
        cache: "no-store",
        credentials: "same-origin",
      });
    } catch {
      return { ok: false, status: 0, code: "network" };
    }
    if (!response.ok) {
      const parsed = errorSchema.safeParse(await response.json().catch(() => null));
      return { ok: false, status: response.status, code: parsed.success ? parsed.data.error : "unknown" };
    }
    if (response.status === 204 || !options.schema) {
      return { ok: true, data: undefined as T };
    }
    const parsed = options.schema.safeParse(await response.json().catch(() => null));
    return parsed.success
      ? { ok: true, data: parsed.data }
      : { ok: false, status: response.status, code: "invalid_response" };
  }

  list(path: string): Promise<FileResponse<DaemonFileList>> {
    return this.request("GET", "list", { query: { path }, schema: daemonFileListSchema });
  }

  contents(
    path: string,
  ): Promise<FileResponse<{ content: string; permissions: string; modifiedAt: string }>> {
    return this.request("GET", "contents", {
      query: { path },
      schema: z.object({ content: z.string(), permissions: z.string(), modifiedAt: z.string() }),
    });
  }

  write(path: string, content: string, create: boolean): Promise<FileResponse<DaemonFileEntry>> {
    return this.request("POST", "write", {
      query: create ? { path, new: "1" } : { path },
      text: content,
      schema: daemonFileEntrySchema,
    });
  }

  createFolder(path: string): Promise<FileResponse<DaemonFileEntry>> {
    return this.request("POST", "create-folder", { json: { path }, schema: daemonFileEntrySchema });
  }

  rename(items: { from: string; to: string }[]): Promise<FileResponse<DaemonFileBatch>> {
    return this.request("POST", "rename", { json: { items }, schema: daemonFileBatchSchema });
  }

  copy(from: string, to: string): Promise<FileResponse<DaemonFileEntry>> {
    return this.request("POST", "copy", { json: { from, to }, schema: daemonFileEntrySchema });
  }

  delete(paths: string[]): Promise<FileResponse<DaemonFileBatch>> {
    return this.request("POST", "delete", { json: { paths }, schema: daemonFileBatchSchema });
  }

  chmod(items: { path: string; mode: string }[]): Promise<FileResponse<DaemonFileBatch>> {
    return this.request("POST", "chmod", { json: { items }, schema: daemonFileBatchSchema });
  }

  compress(root: string, files: string[], format: ArchiveFormat): Promise<FileResponse<DaemonFileJob>> {
    return this.request("POST", "compress", { json: { root, files, format }, schema: daemonFileJobSchema });
  }

  decompress(path: string, destination: string): Promise<FileResponse<DaemonFileJob>> {
    return this.request("POST", "decompress", { json: { path, destination }, schema: daemonFileJobSchema });
  }

  pull(url: string, directory: string, name: string): Promise<FileResponse<DaemonFileJob>> {
    return this.request("POST", "pull", { json: { url, directory, name }, schema: daemonFileJobSchema });
  }

  sftpImport(request: FileSftpImportRequest): Promise<FileResponse<DaemonFileJob>> {
    return this.request("POST", "sftp-import", { json: request, schema: daemonFileJobSchema });
  }

  jobs(): Promise<FileResponse<DaemonFileJob[]>> {
    return this.request("GET", "jobs", { schema: z.array(daemonFileJobSchema) });
  }

  cancelJob(id: string): Promise<FileResponse<undefined>> {
    return this.request("POST", "cancel-job", { json: { id } });
  }

  uploadToken(directory: string): Promise<FileResponse<FileTransferToken>> {
    return this.request("POST", "upload-token", { json: { directory }, schema: fileTransferTokenSchema });
  }

  downloadToken(path: string): Promise<FileResponse<FileTransferToken>> {
    return this.request("POST", "download-token", { json: { path }, schema: fileTransferTokenSchema });
  }
}

/** Verbindet Ordner und Namen zu einem Pfad mit führendem "/". */
export function joinPath(directory: string, name: string): string {
  const base = directory.replace(/\/+$/, "");
  return `${base}/${name}`.replace(/\/{2,}/g, "/");
}

export function parentPath(path: string): string {
  const trimmed = path.replace(/\/+$/, "");
  const index = trimmed.lastIndexOf("/");
  return index <= 0 ? "/" : trimmed.slice(0, index);
}

export function baseName(path: string): string {
  const trimmed = path.replace(/\/+$/, "");
  return trimmed.slice(trimmed.lastIndexOf("/") + 1);
}

/** Löst einen eingegebenen Zielpfad relativ zum aktuellen Ordner auf ("..", "." und absolute Pfade). */
export function resolvePath(current: string, input: string): string | null {
  const parts = (input.startsWith("/") ? input : `${current}/${input}`).split("/");
  const result: string[] = [];
  for (const part of parts) {
    if (part === "" || part === ".") {
      continue;
    }
    if (part === "..") {
      if (result.length === 0) {
        return null;
      }
      result.pop();
      continue;
    }
    result.push(part);
  }
  return `/${result.join("/")}`;
}
