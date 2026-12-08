import type { NextRequest } from "next/server";
import { EDITOR_MAX_BYTES, filePathSchema } from "@gsp/shared";
import { apiForbidden, apiHandler, apiNotFound } from "@/server/api-v1";
import { jsonError } from "@/server/api-route";
import { canServer } from "@/server/auth/server-access";
import { fileResponse, readLimited } from "@/server/file-response";
import { apiServerAccess } from "@/server/services/api-keys";
import { readFile, writeFile } from "@/server/services/files";

export const dynamic = "force-dynamic";

function pathParam(request: NextRequest): string | null {
  const parsed = filePathSchema.safeParse(request.nextUrl.searchParams.get("path") ?? "");
  return parsed.success && parsed.data !== "/" ? parsed.data : null;
}

/** GET /api/v1/servers/{shortId}/files/contents?path=/server.cfg: Textdatei bis 4 MiB (file.read-content) */
export const GET = apiHandler<{ shortId: string }>(async ({ request, principal, params }) => {
  const access = await apiServerAccess(principal, params.shortId);
  if (!access) {
    return apiNotFound();
  }
  if (!canServer(access, "file.read-content")) {
    return apiForbidden();
  }
  const path = pathParam(request);
  return path === null ? jsonError(422, "invalid_path") : fileResponse(await readFile(access, path));
});

/**
 * PUT /api/v1/servers/{shortId}/files/contents?path=/server.cfg: schreibt den Rumpf als Datei. Bestehende
 * Dateien brauchen file.update, neue file.create.
 */
export const PUT = apiHandler<{ shortId: string }>(async ({ request, principal, params }) => {
  const access = await apiServerAccess(principal, params.shortId);
  if (!access) {
    return apiNotFound();
  }
  const path = pathParam(request);
  if (path === null) {
    return jsonError(422, "invalid_path");
  }
  if (!canServer(access, "file.update") && !canServer(access, "file.create")) {
    return apiForbidden();
  }
  if (!canServer(access, "file.update") || !canServer(access, "file.create")) {
    // Nur eines der Rechte: prüfen, ob die Datei schon existiert
    const existing = await readFile(access, path);
    const exists = existing.ok;
    if (exists ? !canServer(access, "file.update") : !canServer(access, "file.create")) {
      return apiForbidden();
    }
  }
  const content = await readLimited(request, EDITOR_MAX_BYTES);
  if (content === null) {
    return jsonError(413, "file_too_large");
  }
  return fileResponse(await writeFile(access, path, content));
});
