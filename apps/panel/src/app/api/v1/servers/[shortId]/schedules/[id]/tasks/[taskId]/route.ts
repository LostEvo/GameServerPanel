import { apiForbidden, apiHandler, apiNotFound, readApiJson } from "@/server/api-v1";
import { scheduleErrorResponse } from "@/server/api-v1-errors";
import { apiTaskSchema, apiTaskSettings } from "@/lib/schedule-api";
import { canServer } from "@/server/auth/server-access";
import { apiServerAccess } from "@/server/services/api-keys";
import { deleteTask, updateTask } from "@/server/services/schedules";

export const dynamic = "force-dynamic";

const NO_CONTENT = { status: 204, headers: { "Cache-Control": "no-store" } };

type Params = { shortId: string; id: string; taskId: string };

/** PUT /api/v1/servers/{shortId}/schedules/{id}/tasks/{taskId} (schedule.update): ersetzt die Aufgabe */
export const PUT = apiHandler<Params>(async ({ request, principal, params }) => {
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
  const result = await updateTask(access, params.id, params.taskId, apiTaskSettings(body.data));
  return result.status === "ok" ? new Response(null, NO_CONTENT) : scheduleErrorResponse(result);
});

/** DELETE /api/v1/servers/{shortId}/schedules/{id}/tasks/{taskId} (schedule.update) */
export const DELETE = apiHandler<Params>(async ({ principal, params }) => {
  const access = await apiServerAccess(principal, params.shortId);
  if (!access) {
    return apiNotFound();
  }
  if (!canServer(access, "schedule.update")) {
    return apiForbidden();
  }
  const result = await deleteTask(access, params.id, params.taskId);
  return result.status === "ok" ? new Response(null, NO_CONTENT) : scheduleErrorResponse(result);
});
