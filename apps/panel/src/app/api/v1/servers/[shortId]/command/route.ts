import { z } from "zod";
import { apiForbidden, apiHandler, apiNotFound, readApiJson } from "@/server/api-v1";
import { serverResultResponse } from "@/server/api-v1-errors";
import { canServer } from "@/server/auth/server-access";
import { apiServerAccess } from "@/server/services/api-keys";
import { COMMAND_MAX_LENGTH, sendServerCommand } from "@/server/services/servers";

export const dynamic = "force-dynamic";

const bodySchema = z.object({
  command: z
    .string()
    .min(1)
    .max(COMMAND_MAX_LENGTH)
    .refine((value) => !/[\r\n]/.test(value), { error: "Nur eine Zeile" }),
});

/** POST /api/v1/servers/{shortId}/command {"command":"say Hallo"} (control.console.write) */
export const POST = apiHandler<{ shortId: string }>(async ({ request, principal, params }) => {
  const access = await apiServerAccess(principal, params.shortId);
  if (!access) {
    return apiNotFound();
  }
  if (!canServer(access, "control.console.write")) {
    return apiForbidden();
  }
  const body = await readApiJson(request, bodySchema);
  if (!body.ok) {
    return body.response;
  }
  return serverResultResponse(await sendServerCommand(access.current, access.server.id, body.data.command));
});
