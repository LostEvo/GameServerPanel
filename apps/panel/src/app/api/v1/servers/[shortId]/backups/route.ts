import { z } from "zod";
import { BACKUP_IGNORE_LINE_MAX_LENGTH, BACKUP_IGNORE_MAX_LINES } from "@gsp/shared";
import { apiForbidden, apiHandler, apiJson, apiNotFound, readApiJson } from "@/server/api-v1";
import { apiBackup } from "@/server/api-v1-backups";
import { backupErrorResponse } from "@/server/api-v1-errors";
import { canServer } from "@/server/auth/server-access";
import { apiServerAccess } from "@/server/services/api-keys";
import { selectableBackupTargets } from "@/server/services/backup-targets";
import { createBackup, listBackups } from "@/server/services/backups";

export const dynamic = "force-dynamic";

/** GET /api/v1/servers/{shortId}/backups (backup.read): Backups, Limit und wählbare Ziele */
export const GET = apiHandler<{ shortId: string }>(async ({ principal, params }) => {
  const access = await apiServerAccess(principal, params.shortId);
  if (!access) {
    return apiNotFound();
  }
  if (!canServer(access, "backup.read")) {
    return apiForbidden();
  }
  const [overview, targets] = await Promise.all([listBackups(access), selectableBackupTargets()]);
  if (!overview) {
    return apiNotFound();
  }
  return apiJson({
    data: overview.backups.map(apiBackup),
    meta: { limit: overview.limit, used: overview.used, busy: overview.busy, targets },
  });
});

const createSchema = z.object({
  name: z.string().trim().min(1).max(191).optional(),
  ignore: z
    .array(
      z
        .string()
        .trim()
        .min(1)
        .max(BACKUP_IGNORE_LINE_MAX_LENGTH)
        // eslint-disable-next-line no-control-regex
        .regex(/^[^\u0000-\u001f]*$/),
    )
    .max(BACKUP_IGNORE_MAX_LINES)
    .default([]),
  target: z.string().min(1).max(32).optional(),
  locked: z.boolean().default(false),
});

/** POST /api/v1/servers/{shortId}/backups {name?, ignore?, target?, locked?} (backup.create) → 202 */
export const POST = apiHandler<{ shortId: string }>(async ({ request, principal, params }) => {
  const access = await apiServerAccess(principal, params.shortId);
  if (!access) {
    return apiNotFound();
  }
  if (!canServer(access, "backup.create")) {
    return apiForbidden();
  }
  const body = await readApiJson(request, createSchema);
  if (!body.ok) {
    return body.response;
  }
  if (body.data.locked && !canServer(access, "backup.delete")) {
    return apiForbidden();
  }
  const result = await createBackup(access, {
    name: body.data.name ?? `Backup ${new Date().toISOString().slice(0, 16).replace("T", " ")} UTC`,
    ignore: [...new Set(body.data.ignore)],
    targetId: body.data.target ?? null,
    locked: body.data.locked,
  });
  if (result.status !== "ok") {
    return backupErrorResponse(result);
  }
  return apiJson({ data: { id: result.data.id } }, 202);
});
