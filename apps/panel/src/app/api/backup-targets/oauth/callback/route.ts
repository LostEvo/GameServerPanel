import { NextResponse, type NextRequest } from "next/server";
import { requireAdminPermission } from "@/server/auth/guards";
import { env } from "@/server/env";
import { finishBackupOAuth } from "@/server/services/backup-oauth";

export const dynamic = "force-dynamic";

/** GET /api/backup-targets/oauth/callback – Rücksprung vom Anbieter nach dem Login. */
export async function GET(request: NextRequest) {
  const current = await requireAdminPermission("backup-targets.manage");
  const result = await finishBackupOAuth(current, request.nextUrl.searchParams);
  const base = env().APP_URL;
  if (result.status === "ok") {
    return NextResponse.redirect(new URL(`/admin/backup-targets/${result.targetId}?connected=1`, base), 303);
  }
  const target = result.targetId ? `/admin/backup-targets/${result.targetId}` : "/admin/backup-targets";
  return NextResponse.redirect(new URL(`${target}?oauthError=${result.error}`, base), 303);
}
