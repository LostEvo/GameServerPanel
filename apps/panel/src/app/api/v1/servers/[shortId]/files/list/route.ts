import { filePathSchema } from "@gsp/shared";
import { apiForbidden, apiHandler, apiNotFound } from "@/server/api-v1";
import { jsonError } from "@/server/api-route";
import { canServer } from "@/server/auth/server-access";
import { fileResponse } from "@/server/file-response";
import { apiServerAccess } from "@/server/services/api-keys";
import { listFiles } from "@/server/services/files";

export const dynamic = "force-dynamic";

/** GET /api/v1/servers/{shortId}/files/list?path=/ (file.read) */
export const GET = apiHandler<{ shortId: string }>(async ({ request, principal, params }) => {
  const access = await apiServerAccess(principal, params.shortId);
  if (!access) {
    return apiNotFound();
  }
  if (!canServer(access, "file.read")) {
    return apiForbidden();
  }
  const path = filePathSchema.safeParse(request.nextUrl.searchParams.get("path") ?? "/");
  return path.success ? fileResponse(await listFiles(access, path.data)) : jsonError(422, "invalid_path");
});
