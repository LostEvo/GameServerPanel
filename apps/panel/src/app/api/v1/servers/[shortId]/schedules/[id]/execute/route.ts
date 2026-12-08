import { apiForbidden, apiHandler, apiNotFound } from "@/server/api-v1";
import { scheduleErrorResponse } from "@/server/api-v1-errors";
import { canServer } from "@/server/auth/server-access";
import { apiServerAccess } from "@/server/services/api-keys";
import { triggerSchedule } from "@/server/services/schedules";

export const dynamic = "force-dynamic";

/** POST /api/v1/servers/{shortId}/schedules/{id}/execute (schedule.update) → 202; der Worker startet ihn gleich */
export const POST = apiHandler<{ shortId: string; id: string }>(async ({ principal, params }) => {
  const access = await apiServerAccess(principal, params.shortId);
  if (!access) {
    return apiNotFound();
  }
  if (!canServer(access, "schedule.update")) {
    return apiForbidden();
  }
  const result = await triggerSchedule(access, params.id);
  return result.status === "ok"
    ? new Response(null, { status: 202, headers: { "Cache-Control": "no-store" } })
    : scheduleErrorResponse(result);
});
