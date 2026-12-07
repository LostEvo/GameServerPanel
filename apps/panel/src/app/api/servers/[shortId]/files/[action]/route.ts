import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import {
  EDITOR_MAX_BYTES,
  fileChmodRequestSchema,
  fileCompressRequestSchema,
  fileCopyRequestSchema,
  fileCreateFolderRequestSchema,
  fileDecompressRequestSchema,
  fileDeleteRequestSchema,
  fileDownloadTokenRequestSchema,
  filePathSchema,
  filePullRequestSchema,
  fileRenameRequestSchema,
  fileUploadTokenRequestSchema,
  type ServerPermission,
} from "@gsp/shared";
import { jsonError, NO_STORE, sameOrigin } from "@/server/api-route";
import { canServer, resolveServerAccess, type ServerAccess } from "@/server/auth/server-access";
import { getCurrentSession } from "@/server/auth/session";
import { rateLimit } from "@/server/rate-limit";
import {
  cancelFileJob,
  chmodFiles,
  compressFiles,
  copyFile,
  createFolder,
  decompressFile,
  deleteFiles,
  issueDownloadToken,
  issueUploadToken,
  listFileJobs,
  listFiles,
  pullFile,
  readFile,
  renameFiles,
  writeFile,
  type FileResult,
} from "@/server/services/files";

export const dynamic = "force-dynamic";

/** Anfragen pro Nutzer und Minute; der Dateimanager fragt beim Navigieren und für Aufträge regelmäßig nach. */
const REQUESTS_PER_MINUTE = 240;
/** JSON-Rümpfe (Stapel mit bis zu 500 Pfaden) */
const MAX_JSON_BYTES = 2 * 1024 * 1024;

const jobIdSchema = z.object({ id: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/) });

type Params = { params: Promise<{ shortId: string; action: string }> };

/** Daemon-Fehler: Codes des Daemons (z. B. file_denied) gehen durch, Verbindungsfehler werden zu 502. */
function respond<T>(result: FileResult<T>, status = 200): NextResponse {
  if (result.ok) {
    return NextResponse.json(result.data, { status, headers: NO_STORE });
  }
  if (result.error === "not_found") {
    return jsonError(404, "not_found");
  }
  if (result.error !== "daemon") {
    return jsonError(409, result.error === "suspended" ? "server_suspended" : "server_importing");
  }
  const { failure } = result;
  if (failure.kind === "http" && failure.status !== null && failure.status >= 400 && failure.status < 500) {
    return jsonError(failure.status, failure.code ?? "daemon_error");
  }
  const code =
    failure.kind === "unreachable" || failure.kind === "timeout" ? "daemon_unreachable" : "daemon_error";
  return jsonError(502, code);
}

async function authorize(
  request: NextRequest,
  context: Params,
): Promise<{ access: ServerAccess; action: string } | NextResponse> {
  if (!sameOrigin(request)) {
    return jsonError(403, "forbidden");
  }
  const current = await getCurrentSession();
  if (!current || current.session.mfaPending) {
    return jsonError(401, "unauthorized");
  }
  const limit = await rateLimit(`files:${current.user.id}`, REQUESTS_PER_MINUTE, 60);
  if (!limit.allowed) {
    return jsonError(429, "rate_limited", undefined, { "Retry-After": String(limit.retryAfterSeconds) });
  }
  const { shortId, action } = await context.params;
  const access = await resolveServerAccess(current, shortId);
  if (!access) {
    return jsonError(404, "not_found");
  }
  return { access, action };
}

function allowed(access: ServerAccess, ...permissions: ServerPermission[]): boolean {
  return permissions.some((permission) => canServer(access, permission));
}

function pathParam(request: NextRequest): string | null {
  const parsed = filePathSchema.safeParse(request.nextUrl.searchParams.get("path") ?? "/");
  return parsed.success ? parsed.data : null;
}

async function readJson<T extends z.ZodType>(
  request: NextRequest,
  schema: T,
): Promise<z.infer<T> | NextResponse> {
  const text = await readLimited(request, MAX_JSON_BYTES);
  if (text === null) {
    return jsonError(413, "body_too_large");
  }
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return jsonError(400, "invalid_body");
  }
  const parsed = schema.safeParse(body);
  return parsed.success ? parsed.data : jsonError(422, "invalid_body");
}

/** Liest den Rumpf, bricht aber ab, sobald er größer als erlaubt ist. */
async function readLimited(request: NextRequest, limit: number): Promise<string | null> {
  const declared = Number(request.headers.get("content-length") ?? "0");
  if (declared > limit) {
    return null;
  }
  if (!request.body) {
    return "";
  }
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

/** GET list | contents | jobs */
export async function GET(request: NextRequest, context: Params) {
  const auth = await authorize(request, context);
  if (auth instanceof NextResponse) {
    return auth;
  }
  const { access, action } = auth;
  switch (action) {
    case "list": {
      if (!allowed(access, "file.read")) {
        return jsonError(403, "forbidden");
      }
      const path = pathParam(request);
      return path === null ? jsonError(422, "invalid_path") : respond(await listFiles(access, path));
    }
    case "contents": {
      if (!allowed(access, "file.read-content")) {
        return jsonError(403, "forbidden");
      }
      const path = pathParam(request);
      return path === null ? jsonError(422, "invalid_path") : respond(await readFile(access, path));
    }
    case "jobs":
      if (!allowed(access, "file.read")) {
        return jsonError(403, "forbidden");
      }
      return respond(await listFileJobs(access));
    default:
      return jsonError(404, "not_found");
  }
}

/** POST für alle ändernden Aktionen; jede prüft ihr eigenes Recht. */
export async function POST(request: NextRequest, context: Params) {
  const auth = await authorize(request, context);
  if (auth instanceof NextResponse) {
    return auth;
  }
  const { access, action } = auth;
  switch (action) {
    case "write":
      return write(request, access);
    case "create-folder": {
      if (!allowed(access, "file.create")) {
        return jsonError(403, "forbidden");
      }
      const body = await readJson(request, fileCreateFolderRequestSchema);
      return body instanceof NextResponse ? body : respond(await createFolder(access, body.path), 201);
    }
    case "rename": {
      if (!allowed(access, "file.update")) {
        return jsonError(403, "forbidden");
      }
      const body = await readJson(request, fileRenameRequestSchema);
      return body instanceof NextResponse ? body : respond(await renameFiles(access, body.items));
    }
    case "copy": {
      if (!allowed(access, "file.create")) {
        return jsonError(403, "forbidden");
      }
      const body = await readJson(request, fileCopyRequestSchema);
      return body instanceof NextResponse ? body : respond(await copyFile(access, body.from, body.to), 201);
    }
    case "delete": {
      if (!allowed(access, "file.delete")) {
        return jsonError(403, "forbidden");
      }
      const body = await readJson(request, fileDeleteRequestSchema);
      return body instanceof NextResponse ? body : respond(await deleteFiles(access, body.paths));
    }
    case "chmod": {
      if (!allowed(access, "file.update")) {
        return jsonError(403, "forbidden");
      }
      const body = await readJson(request, fileChmodRequestSchema);
      return body instanceof NextResponse ? body : respond(await chmodFiles(access, body.items));
    }
    case "compress": {
      if (!allowed(access, "file.archive")) {
        return jsonError(403, "forbidden");
      }
      const body = await readJson(request, fileCompressRequestSchema);
      return body instanceof NextResponse
        ? body
        : respond(await compressFiles(access, body.root, body.files, body.format), 202);
    }
    case "decompress": {
      if (!allowed(access, "file.archive")) {
        return jsonError(403, "forbidden");
      }
      const body = await readJson(request, fileDecompressRequestSchema);
      return body instanceof NextResponse
        ? body
        : respond(await decompressFile(access, body.path, body.destination), 202);
    }
    case "pull": {
      if (!allowed(access, "file.create")) {
        return jsonError(403, "forbidden");
      }
      const body = await readJson(request, filePullRequestSchema);
      return body instanceof NextResponse
        ? body
        : respond(await pullFile(access, body.url, body.directory, body.name), 202);
    }
    case "cancel-job": {
      if (!allowed(access, "file.archive", "file.create")) {
        return jsonError(403, "forbidden");
      }
      const body = await readJson(request, jobIdSchema);
      if (body instanceof NextResponse) {
        return body;
      }
      const result = await cancelFileJob(access, body.id);
      return result.ok ? new NextResponse(null, { status: 204, headers: NO_STORE }) : respond(result);
    }
    case "upload-token": {
      if (!allowed(access, "file.create")) {
        return jsonError(403, "forbidden");
      }
      const body = await readJson(request, fileUploadTokenRequestSchema);
      return body instanceof NextResponse ? body : respond(await issueUploadToken(access, body.directory));
    }
    case "download-token": {
      if (!allowed(access, "file.read-content")) {
        return jsonError(403, "forbidden");
      }
      const body = await readJson(request, fileDownloadTokenRequestSchema);
      return body instanceof NextResponse ? body : respond(await issueDownloadToken(access, body.path));
    }
    default:
      return jsonError(404, "not_found");
  }
}

/**
 * POST write?path=…[&new=1] – speichert Text aus dem Editor. Bestehende Dateien brauchen file.update; neue
 * Dateien (new=1) file.create, und es wird vorher geprüft, dass es die Datei noch nicht gibt.
 */
async function write(request: NextRequest, access: ServerAccess): Promise<NextResponse> {
  const path = pathParam(request);
  if (path === null || path === "/") {
    return jsonError(422, "invalid_path");
  }
  const creating = request.nextUrl.searchParams.get("new") === "1";
  if (!allowed(access, creating ? "file.create" : "file.update")) {
    return jsonError(403, "forbidden");
  }
  const content = await readLimited(request, EDITOR_MAX_BYTES);
  if (content === null) {
    return jsonError(413, "file_too_large");
  }
  if (creating) {
    const slash = path.lastIndexOf("/");
    const parent = slash <= 0 ? "/" : path.slice(0, slash);
    const listing = await listFiles(access, parent);
    if (!listing.ok) {
      // Ein fehlender Ordner wird beim Schreiben angelegt
      if (!(listing.error === "daemon" && listing.failure.code === "file_not_found")) {
        return respond(listing);
      }
    } else if (listing.data.entries.some((entry) => entry.name === path.slice(slash + 1))) {
      return jsonError(409, "file_exists");
    }
  }
  return respond(await writeFile(access, path, content), creating ? 201 : 200);
}
