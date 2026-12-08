import { apiForbidden, apiHandler, apiJson } from "@/server/api-v1";
import { parsePage } from "@/lib/utils";
import { keyAllowsAdmin } from "@/server/services/api-keys";
import { listUsers } from "@/server/services/admin-users";

export const dynamic = "force-dynamic";

/** GET /api/v1/admin/users?page=1&query= (admin.users.read) */
export const GET = apiHandler(async ({ request, principal }) => {
  if (!(await keyAllowsAdmin(principal, "users.read"))) {
    return apiForbidden();
  }
  const page = parsePage(request.nextUrl.searchParams.get("page") ?? undefined);
  const result = await listUsers({
    query: request.nextUrl.searchParams.get("query") ?? "",
    page,
    filter: "all",
  });
  return apiJson({
    data: result.items.map((user) => ({
      id: user.id,
      username: user.username,
      displayName: user.displayName,
      email: user.email,
      suspended: user.suspended,
      rootAdmin: user.rootAdmin,
      adminRole: user.adminRole ? user.adminRole.name : null,
      twoFactor: user.totpEnabledAt !== null,
      servers: user._count.servers,
      createdAt: user.createdAt.toISOString(),
    })),
    meta: { page, pageCount: result.pageCount, total: result.total },
  });
});
