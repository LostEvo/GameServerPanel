import { renderNodeInstallScript } from "@/server/install/node-script";
import { env } from "@/server/env";

export const dynamic = "force-dynamic";

/** GET /api/install/node – Installationsskript für Nodes (ohne Geheimnisse; der Befehl im Panel übergibt das Token). */
export function GET() {
  return new Response(renderNodeInstallScript(env().APP_URL), {
    headers: {
      "Content-Type": "text/x-shellscript; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
