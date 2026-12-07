import {
  daemonUploadStateSchema,
  UPLOAD_CHUNK_BYTES,
  type DaemonUploadState,
  type FileTransferToken,
} from "@gsp/shared";
import { z } from "zod";
import type { FileClient } from "./file-client";

export type UploadStatus = "queued" | "uploading" | "done" | "failed" | "canceled";

export interface UploadItem {
  id: string;
  /** Name relativ zum Zielordner, darf Unterordner enthalten (Ordner per Drag & Drop) */
  name: string;
  directory: string;
  size: number;
  sent: number;
  status: UploadStatus;
  /** Fehlercode für die Übersetzung */
  error: string | null;
}

interface Task {
  item: UploadItem;
  file: File;
  controller: AbortController;
  /** Upload-ID beim Daemon, sobald angelegt */
  remoteId: string | null;
}

/** Gleichzeitige Uploads; mehr bringt bei einem Daemon kaum etwas. */
const PARALLEL = 2;
/** Wiederholungen je Teilstück bei Netzwerkfehlern */
const RETRIES = 4;
/** Token wird erneuert, wenn es in weniger als 30 Sekunden abläuft. */
const TOKEN_MARGIN_MS = 30_000;

const errorSchema = z.object({ error: z.string(), state: daemonUploadStateSchema.optional() }).loose();

class UploadError extends Error {
  constructor(
    readonly code: string,
    readonly state?: DaemonUploadState,
  ) {
    super(code);
  }
}

/**
 * Lädt Dateien in Teilstücken direkt zum Daemon. Das Panel stellt nur kurzlebige Tokens aus; bricht die
 * Verbindung ab, wird an der vom Daemon gemeldeten Stelle fortgesetzt.
 */
export class Uploader {
  private readonly tasks = new Map<string, Task>();
  private readonly tokens = new Map<string, FileTransferToken>();
  private running = 0;
  private counter = 0;

  constructor(
    private readonly client: FileClient,
    private readonly onChange: (items: UploadItem[]) => void,
  ) {}

  items(): UploadItem[] {
    return [...this.tasks.values()].map((task) => ({ ...task.item }));
  }

  add(files: { file: File; name: string }[], directory: string): void {
    for (const { file, name } of files) {
      this.counter += 1;
      const id = `u${Date.now().toString(36)}${this.counter}`;
      this.tasks.set(id, {
        item: { id, name, directory, size: file.size, sent: 0, status: "queued", error: null },
        file,
        controller: new AbortController(),
        remoteId: null,
      });
    }
    this.emit();
    this.pump();
  }

  cancel(id: string): void {
    const task = this.tasks.get(id);
    if (!task || task.item.status === "done") {
      return;
    }
    task.controller.abort();
    if (task.item.status === "queued") {
      task.item.status = "canceled";
      this.emit();
    }
  }

  /** Entfernt abgeschlossene, fehlgeschlagene und abgebrochene Einträge aus der Liste. */
  clearFinished(): void {
    for (const [id, task] of this.tasks) {
      if (task.item.status !== "queued" && task.item.status !== "uploading") {
        this.tasks.delete(id);
      }
    }
    this.emit();
  }

  retry(id: string): void {
    const task = this.tasks.get(id);
    if (!task || (task.item.status !== "failed" && task.item.status !== "canceled")) {
      return;
    }
    task.controller = new AbortController();
    task.item.status = "queued";
    task.item.error = null;
    this.emit();
    this.pump();
  }

  private emit(): void {
    this.onChange(this.items());
  }

  private pump(): void {
    while (this.running < PARALLEL) {
      const next = [...this.tasks.values()].find((task) => task.item.status === "queued");
      if (!next) {
        return;
      }
      this.running += 1;
      next.item.status = "uploading";
      this.emit();
      void this.run(next).finally(() => {
        this.running -= 1;
        this.emit();
        this.pump();
      });
    }
  }

  private async token(directory: string, force = false): Promise<FileTransferToken> {
    const cached = this.tokens.get(directory);
    if (!force && cached && new Date(cached.expiresAt).getTime() - Date.now() > TOKEN_MARGIN_MS) {
      return cached;
    }
    const result = await this.client.uploadToken(directory);
    if (!result.ok) {
      throw new UploadError(result.code);
    }
    this.tokens.set(directory, result.data);
    return result.data;
  }

  /** Anfrage an den Daemon; bei abgelaufenem Token einmal mit neuem Token wiederholen. */
  private async daemon(
    task: Task,
    method: "POST" | "PUT" | "GET" | "DELETE",
    path: string,
    body?: BodyInit,
    contentType?: string,
  ): Promise<DaemonUploadState> {
    for (let attempt = 0; ; attempt += 1) {
      const token = await this.token(task.item.directory, attempt > 0);
      const headers: Record<string, string> = { Authorization: `Bearer ${token.token}` };
      if (contentType) {
        headers["Content-Type"] = contentType;
      }
      const response = await fetch(`${token.url}/api/servers/${token.serverUuid}${path}`, {
        method,
        headers,
        body,
        signal: task.controller.signal,
        mode: "cors",
        credentials: "omit",
      });
      if (response.ok) {
        return daemonUploadStateSchema.parse(await response.json());
      }
      const parsed = errorSchema.safeParse(await response.json().catch(() => null));
      const code = parsed.success ? parsed.data.error : `http_${response.status}`;
      if (response.status === 401 && code === "token_expired" && attempt === 0) {
        continue;
      }
      throw new UploadError(code, parsed.success ? parsed.data.state : undefined);
    }
  }

  private async run(task: Task): Promise<void> {
    const { item, file } = task;
    try {
      let state: DaemonUploadState;
      if (task.remoteId) {
        state = await this.daemon(task, "GET", `/uploads/${task.remoteId}`);
      } else {
        state = await this.daemon(
          task,
          "POST",
          "/uploads",
          JSON.stringify({ name: item.name, size: file.size }),
          "application/json",
        );
        task.remoteId = state.id;
      }
      let retries = 0;
      while (!state.complete) {
        item.sent = state.offset;
        this.emit();
        const end = Math.min(state.offset + UPLOAD_CHUNK_BYTES, file.size);
        try {
          state = await this.daemon(
            task,
            "PUT",
            `/uploads/${state.id}?offset=${state.offset}`,
            file.slice(state.offset, end),
            "application/octet-stream",
          );
          retries = 0;
        } catch (error) {
          if (task.controller.signal.aborted) {
            throw error;
          }
          if (error instanceof UploadError && error.code === "offset_mismatch" && error.state) {
            state = error.state;
            continue;
          }
          const transient =
            !(error instanceof UploadError) || error.code === "chunk_failed" || error.code === "upload_busy";
          if (!transient || retries >= RETRIES) {
            throw error;
          }
          retries += 1;
          await new Promise((resolve) => setTimeout(resolve, 500 * 2 ** retries));
          state = await this.daemon(task, "GET", `/uploads/${state.id}`);
        }
      }
      item.sent = file.size;
      item.status = "done";
    } catch (error) {
      if (task.controller.signal.aborted) {
        item.status = "canceled";
        if (task.remoteId) {
          const remote = task.remoteId;
          task.remoteId = null;
          void this.abortRemote(item.directory, remote);
        }
      } else {
        item.status = "failed";
        item.error = error instanceof UploadError ? error.code : "network";
        // Unbekannte oder abgelaufene Sitzungen beim nächsten Versuch neu anlegen
        if (item.error === "upload_not_found") {
          task.remoteId = null;
        }
      }
    }
  }

  private async abortRemote(directory: string, id: string): Promise<void> {
    try {
      const token = await this.token(directory);
      await fetch(`${token.url}/api/servers/${token.serverUuid}/uploads/${id}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${token.token}` },
        mode: "cors",
        credentials: "omit",
      });
    } catch {
      // Der Daemon räumt verwaiste Uploads selbst auf.
    }
  }
}
