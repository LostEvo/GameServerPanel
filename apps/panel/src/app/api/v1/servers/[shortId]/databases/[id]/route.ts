import { apiForbidden, apiHandler, apiNotFound } from "@/server/api-v1";
import { databaseErrorResponse } from "@/server/api-v1-errors";
import { canServer } from "@/server/auth/server-access";
import { apiServerAccess } from "@/server/services/api-keys";
import { deleteDatabase } from "@/server/services/databases";

export const dynamic = "force-dynamic";

/** DELETE /api/v1/servers/{shortId}/databases/{id} (database.delete): löscht auf dem Host und im Panel */
export const DELETE = apiHandler<{ shortId: string; id: string }>(async ({ principal, params }) => {
  const access = await apiServerAccess(principal, params.shortId);
  if (!access) {
    return apiNotFound();
  }
  if (!canServer(access, "database.delete")) {
    return apiForbidden();
  }
  const result = await deleteDatabase(access, params.id);
  return result.status === "ok"
    ? new Response(null, { status: 204, headers: { "Cache-Control": "no-store" } })
    : databaseErrorResponse(result);
});
