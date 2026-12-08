import { z } from "zod";
import { POWER_ACTIONS } from "@gsp/shared";
import { POWER_PERMISSIONS } from "@/lib/server-state";
import { apiForbidden, apiHandler, apiNotFound, readApiJson } from "@/server/api-v1";
import { canServer } from "@/server/auth/server-access";
import { serverResultResponse } from "@/server/api-v1-errors";
import { apiServerAccess } from "@/server/services/api-keys";
import { sendPowerAction } from "@/server/services/servers";

export const dynamic = "force-dynamic";

const bodySchema = z.object({ signal: z.enum(POWER_ACTIONS) });

/** POST /api/v1/servers/{shortId}/power {"signal":"start|stop|restart|kill"} */
export const POST = apiHandler<{ shortId: string }>(async ({ request, principal, params }) => {
  const access = await apiServerAccess(principal, params.shortId);
  if (!access) {
    return apiNotFound();
  }
  const body = await readApiJson(request, bodySchema);
  if (!body.ok) {
    return body.response;
  }
  if (!canServer(access, POWER_PERMISSIONS[body.data.signal])) {
    return apiForbidden();
  }
  return serverResultResponse(await sendPowerAction(access.current, access.server.id, body.data.signal));
});
