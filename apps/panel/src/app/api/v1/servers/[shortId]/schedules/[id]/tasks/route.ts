import { apiForbidden, apiHandler, apiJson, apiNotFound, readApiJson } from "@/server/api-v1";
import { scheduleErrorResponse } from "@/server/api-v1-errors";
import { apiTaskSchema, apiTaskSettings } from "@/lib/schedule-api";
import { canServer } from "@/server/auth/server-access";
import { apiServerAccess } from "@/server/services/api-keys";
import { createTask } from "@/server/services/schedules";

export const dynamic = "force-dynamic";

/**
 * POST /api/v1/servers/{shortId}/schedules/{id}/tasks (schedule.update) → 201. Die Aufgabe selbst muss der
 * Schlüssel ebenfalls ausführen dürfen (z. B. control.restart für einen Neustart).
 */
export const POST = apiHandler<{ shortId: string; id: string }>(async ({ request, principal, params }) => {
  const access = await apiServerAccess(principal, params.shortId);
  if (!access) {
    return apiNotFound();
  }
  if (!canServer(access, "schedule.update")) {
    return apiForbidden();
  }
  const body = await readApiJson(request, apiTaskSchema);
  if (!body.ok) {
    return body.response;
  }
  const result = await createTask(access, params.id, apiTaskSettings(body.data));
  if (result.status !== "ok") {
    return scheduleErrorResponse(result);
  }
  return apiJson({ data: { id: result.data.id } }, 201);
});
