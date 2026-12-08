import { apiForbidden, apiHandler, apiJson, apiNotFound, readApiJson } from "@/server/api-v1";
import { scheduleErrorResponse } from "@/server/api-v1-errors";
import { apiScheduleSchema } from "@/lib/schedule-api";
import { apiSchedule } from "@/server/api-v1-schedules";
import { canServer } from "@/server/auth/server-access";
import { apiServerAccess } from "@/server/services/api-keys";
import { createSchedule, listSchedules } from "@/server/services/schedules";

export const dynamic = "force-dynamic";

/** GET /api/v1/servers/{shortId}/schedules (schedule.read) */
export const GET = apiHandler<{ shortId: string }>(async ({ principal, params }) => {
  const access = await apiServerAccess(principal, params.shortId);
  if (!access) {
    return apiNotFound();
  }
  if (!canServer(access, "schedule.read")) {
    return apiForbidden();
  }
  return apiJson({ data: (await listSchedules(access)).map(apiSchedule) });
});

/** POST /api/v1/servers/{shortId}/schedules {name, cron, enabled?, onlyWhenOnline?} (schedule.create) → 201 */
export const POST = apiHandler<{ shortId: string }>(async ({ request, principal, params }) => {
  const access = await apiServerAccess(principal, params.shortId);
  if (!access) {
    return apiNotFound();
  }
  if (!canServer(access, "schedule.create")) {
    return apiForbidden();
  }
  const body = await readApiJson(request, apiScheduleSchema);
  if (!body.ok) {
    return body.response;
  }
  const result = await createSchedule(access, body.data);
  if (result.status !== "ok") {
    return scheduleErrorResponse(result);
  }
  return apiJson({ data: { id: result.data.id } }, 201);
});
