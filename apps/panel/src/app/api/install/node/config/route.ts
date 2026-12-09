import type { NextRequest } from "next/server";
import { remoteError } from "@/server/remote";
import { redeemNodeInstallToken } from "@/server/services/node-install";
import { nodeConfigFor } from "@/server/services/nodes";

export const dynamic = "force-dynamic";

/** GET /api/install/node/config – config.yml der Node gegen das Einmal-Token aus dem Installationsbefehl. */
export async function GET(request: NextRequest) {
  const result = await redeemNodeInstallToken(request.headers.get("authorization"));
  if (result.status === "rate_limited") {
    return remoteError(429, "rate_limited", "Zu viele Versuche.");
  }
  if (result.status === "invalid") {
    return remoteError(
      401,
      "invalid_token",
      "Der Installationsbefehl ist abgelaufen oder wurde schon verwendet.",
    );
  }
  return new Response(nodeConfigFor(result.node), {
    headers: { "Content-Type": "text/yaml; charset=utf-8", "Cache-Control": "no-store" },
  });
}
