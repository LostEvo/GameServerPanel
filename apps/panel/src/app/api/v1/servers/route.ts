import { apiForbidden, apiHandler, apiJson } from "@/server/api-v1";
import { apiServerData } from "@/server/api-v1-data";
import { listUserServers } from "@/server/auth/server-access";
import { apiServerAccess, keyAllows } from "@/server/services/api-keys";

export const dynamic = "force-dynamic";

/** GET /api/v1/servers: eigene Server und solche mit Sub-User-Zugang (Scope servers.list) */
export const GET = apiHandler(async ({ principal }) => {
  if (!keyAllows(principal, "servers.list")) {
    return apiForbidden();
  }
  const servers = await listUserServers(principal.current.user.id);
  const data = [];
  for (const server of servers) {
    const access = await apiServerAccess(principal, server.shortId);
    const item = access ? await apiServerData(access) : null;
    if (item) {
      data.push(item);
    }
  }
  return apiJson({ data });
});
