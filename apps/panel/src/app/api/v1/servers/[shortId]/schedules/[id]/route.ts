import { apiForbidden, apiHandler, apiJson, apiNotFound, readApiJson } from "@/server/api-v1";
import { scheduleErrorResponse } from "@/server/api-v1-errors";
import { apiSchedulePatchSchema } from "@/lib/schedule-api";
import { apiScheduleDetail } from "@/server/api-v1-schedules";
import { canServer } from "@/server/auth/server-access";
import { apiServerAccess } from "@/server/services/api-keys";
import { deleteSchedule, getSchedule, updateSchedule } from "@/server/services/schedules";

export const dynamic = "force-dynamic";

const NO_CONTENT = { status: 204, headers: { "Cache-Control": "no-store" } };

/** GET /api/v1/servers/{shortId}/schedules/{id} (schedule.read): mit Aufgaben */
export const GET = apiHandler<{ shortId: string; id: string }>(async ({ principal, params }) => {
  const access = await apiServerAccess(principal, params.shortId);
  if (!access) {
    return apiNotFound();
  }
  if (!canServer(access, "schedule.read")) {
    return apiForbidden();
  }
  const schedule = await getSchedule(access, params.id);
  return schedule ? apiJson({ data: apiScheduleDetail(schedule) }) : apiNotFound();
});

/** PATCH /api/v1/servers/{shortId}/schedules/{id} {name?, cron?, enabled?, onlyWhenOnline?} (schedule.update) */
export const PATCH = apiHandler<{ shortId: string; id: string }>(async ({ request, principal, params }) => {
  const access = await apiServerAccess(principal, params.shortId);
  if (!access) {
    return apiNotFound();
  }
  if (!canServer(access, "schedule.update")) {
    return apiForbidden();
  }
  const body = await readApiJson(request, apiSchedulePatchSchema);
  if (!body.ok) {
    return body.response;
  }
  const current = await getSchedule(access, params.id);
  if (!current) {
    return apiNotFound();
  }
  const result = await updateSchedule(access, current.id, {
    name: body.data.name ?? current.name,
    cron: body.data.cron ?? current.cron,
    enabled: body.data.enabled ?? current.enabled,
    onlyWhenOnline: body.data.onlyWhenOnline ?? current.onlyWhenOnline,
  });
  return result.status === "ok" ? new Response(null, NO_CONTENT) : scheduleErrorResponse(result);
});

/** DELETE /api/v1/servers/{shortId}/schedules/{id} (schedule.delete) */
export const DELETE = apiHandler<{ shortId: string; id: string }>(async ({ principal, params }) => {
  const access = await apiServerAccess(principal, params.shortId);
  if (!access) {
    return apiNotFound();
  }
  if (!canServer(access, "schedule.delete")) {
    return apiForbidden();
  }
  const result = await deleteSchedule(access, params.id);
  return result.status === "ok" ? new Response(null, NO_CONTENT) : scheduleErrorResponse(result);
});
