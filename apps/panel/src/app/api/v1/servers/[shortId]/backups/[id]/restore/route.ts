import { z } from "zod";
import { apiForbidden, apiHandler, apiJson, apiNotFound, readApiJson } from "@/server/api-v1";
import { backupErrorResponse } from "@/server/api-v1-errors";
import { canServer } from "@/server/auth/server-access";
import { apiServerAccess } from "@/server/services/api-keys";
import { restoreBackup } from "@/server/services/backups";

export const dynamic = "force-dynamic";

const bodySchema = z.object({ truncate: z.boolean().default(false) });

/**
 * POST /api/v1/servers/{shortId}/backups/{id}/restore {"truncate":false} (backup.restore) → 202. Der Server
 * muss gestoppt sein; bis zum Ende ist er gesperrt (Status "restoring").
 */
export const POST = apiHandler<{ shortId: string; id: string }>(async ({ request, principal, params }) => {
  const access = await apiServerAccess(principal, params.shortId);
  if (!access) {
    return apiNotFound();
  }
  if (!canServer(access, "backup.restore")) {
    return apiForbidden();
  }
  const body = await readApiJson(request, bodySchema);
  if (!body.ok) {
    return body.response;
  }
  const result = await restoreBackup(access, params.id, body.data.truncate);
  if (result.status !== "ok") {
    return backupErrorResponse(result);
  }
  return apiJson({ data: { restoring: true } }, 202);
});
