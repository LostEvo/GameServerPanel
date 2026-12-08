import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { requireAdminPermission } from "@/server/auth/guards";
import { env } from "@/server/env";
import { startBackupOAuth } from "@/server/services/backup-oauth";

export const dynamic = "force-dynamic";

/** GET /admin/backup-targets/{id}/connect – leitet zum Login bei Microsoft, Google oder Dropbox weiter. */
export async function GET(_request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const current = await requireAdminPermission("backup-targets.manage");
  const { id } = await context.params;
  const url = await startBackupOAuth(current, id);
  if (!url) {
    return NextResponse.redirect(new URL("/admin/backup-targets", env().APP_URL), 303);
  }
  return NextResponse.redirect(url, 303);
}
