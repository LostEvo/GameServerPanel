import { apiForbidden, apiHandler, apiJson } from "@/server/api-v1";
import { parsePage } from "@/lib/utils";
import { keyAllowsAdmin } from "@/server/services/api-keys";
import { listServers } from "@/server/services/servers";

export const dynamic = "force-dynamic";

/** GET /api/v1/admin/servers?page=1&query= (admin.servers.read) */
export const GET = apiHandler(async ({ request, principal }) => {
  if (!(await keyAllowsAdmin(principal, "servers.read"))) {
    return apiForbidden();
  }
  const page = parsePage(request.nextUrl.searchParams.get("page") ?? undefined);
  const result = await listServers({ query: request.nextUrl.searchParams.get("query") ?? "", page });
  return apiJson({
    data: result.items.map((server) => ({
      id: server.id,
      shortId: server.shortId,
      uuid: server.uuid,
      externalId: server.externalId,
      name: server.name,
      status: server.status,
      owner: { id: server.owner.id, username: server.owner.username },
      node: { id: server.node.id, name: server.node.name },
      egg: { id: server.egg.id, name: server.egg.name },
      address: { ip: server.allocation.ipAlias ?? server.allocation.ip, port: server.allocation.port },
      limits: { memory: server.memory, swap: server.swap, disk: server.disk, cpu: server.cpu, io: server.io },
      createdAt: server.createdAt.toISOString(),
    })),
    meta: { page, pageCount: result.pageCount, total: result.total },
  });
});
