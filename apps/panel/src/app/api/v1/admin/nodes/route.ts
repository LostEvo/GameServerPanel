import { apiForbidden, apiHandler, apiJson } from "@/server/api-v1";
import { keyAllowsAdmin } from "@/server/services/api-keys";
import { listNodes } from "@/server/services/nodes";

export const dynamic = "force-dynamic";

/** GET /api/v1/admin/nodes (admin.nodes.read) mit Belegung und letztem Verbrauch */
export const GET = apiHandler(async ({ principal }) => {
  if (!(await keyAllowsAdmin(principal, "nodes.read"))) {
    return apiForbidden();
  }
  const nodes = await listNodes(Date.now());
  return apiJson({
    data: nodes.map((node) => ({
      ...node,
      usage: node.usage ? { ...node.usage, ts: node.usage.ts.toISOString() } : null,
    })),
  });
});
