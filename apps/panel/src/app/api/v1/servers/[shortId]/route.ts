import { apiHandler, apiJson, apiNotFound } from "@/server/api-v1";
import { apiServerData } from "@/server/api-v1-data";
import { apiServerAccess } from "@/server/services/api-keys";

export const dynamic = "force-dynamic";

/** GET /api/v1/servers/{shortId}: Server mit den für diesen Key wirksamen Rechten */
export const GET = apiHandler<{ shortId: string }>(async ({ principal, params }) => {
  const access = await apiServerAccess(principal, params.shortId);
  const data = access ? await apiServerData(access) : null;
  return data ? apiJson(data) : apiNotFound();
});
