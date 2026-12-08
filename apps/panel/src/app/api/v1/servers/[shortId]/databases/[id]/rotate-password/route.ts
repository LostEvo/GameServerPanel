import { apiForbidden, apiHandler, apiJson, apiNotFound } from "@/server/api-v1";
import { databaseErrorResponse } from "@/server/api-v1-errors";
import { canServer } from "@/server/auth/server-access";
import { apiServerAccess } from "@/server/services/api-keys";
import { rotateDatabasePassword } from "@/server/services/databases";

export const dynamic = "force-dynamic";

/**
 * POST /api/v1/servers/{shortId}/databases/{id}/rotate-password (database.update). Das neue Passwort
 * steht nur mit database.view-password in der Antwort, sonst 204.
 */
export const POST = apiHandler<{ shortId: string; id: string }>(async ({ principal, params }) => {
  const access = await apiServerAccess(principal, params.shortId);
  if (!access) {
    return apiNotFound();
  }
  if (!canServer(access, "database.update")) {
    return apiForbidden();
  }
  const result = await rotateDatabasePassword(access, params.id);
  if (result.status !== "ok") {
    return databaseErrorResponse(result);
  }
  return canServer(access, "database.view-password")
    ? apiJson({ data: { password: result.data.password } })
    : new Response(null, { status: 204, headers: { "Cache-Control": "no-store" } });
});
