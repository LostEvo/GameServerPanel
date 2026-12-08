import { apiHandler, apiJson, apiNotFound } from "@/server/api-v1";
import { loadServerStateResponse } from "@/server/live-state";
import { apiServerAccess } from "@/server/services/api-keys";

export const dynamic = "force-dynamic";

/**
 * GET /api/v1/servers/{shortId}/resources: Zustand und Verbrauch wie in der Übersicht. Die letzten
 * Konsolenzeilen nur mit control.console.read.
 */
export const GET = apiHandler<{ shortId: string }>(async ({ principal, params }) => {
  const access = await apiServerAccess(principal, params.shortId);
  const data = access ? await loadServerStateResponse(access) : null;
  return data ? apiJson(data) : apiNotFound();
});
