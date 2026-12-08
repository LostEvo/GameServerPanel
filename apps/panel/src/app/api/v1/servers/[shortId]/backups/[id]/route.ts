import { apiForbidden, apiHandler, apiJson, apiNotFound } from "@/server/api-v1";
import { apiBackup } from "@/server/api-v1-backups";
import { backupErrorResponse } from "@/server/api-v1-errors";
import { canServer } from "@/server/auth/server-access";
import { apiServerAccess } from "@/server/services/api-keys";
import { deleteBackup, getBackup } from "@/server/services/backups";

export const dynamic = "force-dynamic";

/** GET /api/v1/servers/{shortId}/backups/{id} (backup.read) */
export const GET = apiHandler<{ shortId: string; id: string }>(async ({ principal, params }) => {
  const access = await apiServerAccess(principal, params.shortId);
  if (!access) {
    return apiNotFound();
  }
  if (!canServer(access, "backup.read")) {
    return apiForbidden();
  }
  const backup = await getBackup(access, params.id);
  return backup ? apiJson({ data: apiBackup(backup) }) : apiNotFound();
});

/** DELETE /api/v1/servers/{shortId}/backups/{id} (backup.delete); bricht ein laufendes Backup ab */
export const DELETE = apiHandler<{ shortId: string; id: string }>(async ({ principal, params }) => {
  const access = await apiServerAccess(principal, params.shortId);
  if (!access) {
    return apiNotFound();
  }
  if (!canServer(access, "backup.delete")) {
    return apiForbidden();
  }
  const result = await deleteBackup(access, params.id);
  if (result.status !== "ok") {
    return backupErrorResponse(result);
  }
  return new Response(null, { status: 204, headers: { "Cache-Control": "no-store" } });
});
