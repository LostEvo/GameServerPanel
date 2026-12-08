import { z } from "zod";
import { apiForbidden, apiHandler, apiNotFound, readApiJson } from "@/server/api-v1";
import { backupErrorResponse } from "@/server/api-v1-errors";
import { canServer } from "@/server/auth/server-access";
import { apiServerAccess } from "@/server/services/api-keys";
import { setBackupLocked } from "@/server/services/backups";

export const dynamic = "force-dynamic";

const bodySchema = z.object({ locked: z.boolean() });

/** POST /api/v1/servers/{shortId}/backups/{id}/lock {"locked":true|false} (backup.delete) */
export const POST = apiHandler<{ shortId: string; id: string }>(async ({ request, principal, params }) => {
  const access = await apiServerAccess(principal, params.shortId);
  if (!access) {
    return apiNotFound();
  }
  if (!canServer(access, "backup.delete")) {
    return apiForbidden();
  }
  const body = await readApiJson(request, bodySchema);
  if (!body.ok) {
    return body.response;
  }
  const result = await setBackupLocked(access, params.id, body.data.locked);
  if (result.status !== "ok") {
    return backupErrorResponse(result);
  }
  return new Response(null, { status: 204, headers: { "Cache-Control": "no-store" } });
});
