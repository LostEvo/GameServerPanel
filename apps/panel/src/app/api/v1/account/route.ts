import { apiForbidden, apiHandler, apiJson } from "@/server/api-v1";
import { keyAllows } from "@/server/services/api-keys";

export const dynamic = "force-dynamic";

/** GET /api/v1/account: eigenes Konto (Scope account.read) */
export const GET = apiHandler(({ principal }) => {
  if (!keyAllows(principal, "account.read")) {
    return apiForbidden();
  }
  const { user } = principal.current;
  return apiJson({
    id: user.id,
    username: user.username,
    displayName: user.displayName,
    email: user.email,
    locale: user.locale,
    twoFactor: user.totpEnabledAt !== null,
    adminPermissions: principal.current.adminPermissions,
    createdAt: user.createdAt.toISOString(),
    apiKey: { name: principal.key.name, scopes: principal.key.scopes },
  });
});
