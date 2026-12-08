import { apiForbidden, apiHandler, apiJson, apiNotFound } from "@/server/api-v1";
import { backupErrorResponse } from "@/server/api-v1-errors";
import { canServer } from "@/server/auth/server-access";
import { apiServerAccess } from "@/server/services/api-keys";
import { backupDownloadUrl } from "@/server/services/backups";

export const dynamic = "force-dynamic";

/** GET /api/v1/servers/{shortId}/backups/{id}/download (backup.download): Einmal-Link, 60 s gültig */
export const GET = apiHandler<{ shortId: string; id: string }>(async ({ principal, params }) => {
  const access = await apiServerAccess(principal, params.shortId);
  if (!access) {
    return apiNotFound();
  }
  if (!canServer(access, "backup.download")) {
    return apiForbidden();
  }
  const result = await backupDownloadUrl(access, params.id);
  if (result.status !== "ok") {
    return backupErrorResponse(result);
  }
  return apiJson({ data: { url: result.data.url, expiresIn: 60 } });
});
