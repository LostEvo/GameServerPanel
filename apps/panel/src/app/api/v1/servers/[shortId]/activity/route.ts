import { apiForbidden, apiHandler, apiJson, apiNotFound } from "@/server/api-v1";
import { canServer } from "@/server/auth/server-access";
import { parsePage } from "@/lib/utils";
import { apiServerAccess, keyAllowsAdmin } from "@/server/services/api-keys";
import { listActivity } from "@/server/services/activity-log";

export const dynamic = "force-dynamic";

/** GET /api/v1/servers/{shortId}/activity?page=1 (activity.read), 50 Einträge pro Seite */
export const GET = apiHandler<{ shortId: string }>(async ({ request, principal, params }) => {
  const access = await apiServerAccess(principal, params.shortId);
  if (!access) {
    return apiNotFound();
  }
  if (!canServer(access, "activity.read")) {
    return apiForbidden();
  }
  const page = parsePage(request.nextUrl.searchParams.get("page") ?? undefined);
  const result = await listActivity(
    {
      view: "server",
      serverId: access.server.id,
      viewerId: principal.current.user.id,
      admin: await keyAllowsAdmin(principal, "activity.read"),
    },
    { page, group: null },
  );
  return apiJson({
    data: result.items.map((item) => ({
      id: item.id,
      event: item.event,
      createdAt: item.createdAt.toISOString(),
      ip: item.ip,
      actor: item.actor ? { id: item.actor.id, username: item.actor.username } : null,
      viaDaemon: item.viaDaemon,
      apiKey: item.apiKey,
      properties: Object.fromEntries(item.details.map((detail) => [detail.key, detail.value])),
    })),
    meta: { page, pageCount: result.pageCount, total: result.total },
  });
});
