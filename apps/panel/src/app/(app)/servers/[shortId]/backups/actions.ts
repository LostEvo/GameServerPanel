"use server";

import type { Route } from "next";
import { revalidatePath } from "next/cache";
import { getTranslations } from "next-intl/server";
import { z } from "zod";
import { parseBackupIgnore, type ServerPermission } from "@gsp/shared";
import { formBoolean, formString, type ActionState } from "@/lib/action-state";
import { canServer, requireServerAccess, type ServerAccess } from "@/server/auth/server-access";
import { daemonFailureMessage } from "@/server/server-messages";
import {
  backupDownloadUrl,
  createBackup,
  deleteBackup,
  restoreBackup,
  setBackupLocked,
  type BackupResult,
} from "@/server/services/backups";
import { parseInput } from "@/server/validation";

const createSchema = z.object({
  name: z.string().trim().max(191),
  targetId: z.string().max(32),
  ignore: z.string().max(30_000),
  locked: z.boolean(),
});

async function access(formData: FormData, permission: ServerPermission): Promise<ServerAccess | null> {
  const result = await requireServerAccess(formString(formData, "shortId"));
  return canServer(result, permission) ? result : null;
}

async function resultState<T>(result: BackupResult<T>, success: string): Promise<ActionState> {
  if (result.status === "ok") {
    return { status: "success", message: success };
  }
  if (result.status === "daemon") {
    return { status: "error", message: await daemonFailureMessage(result.failure) };
  }
  const t = await getTranslations("servers.backups.errors");
  return { status: "error", message: t(result.error) };
}

async function forbidden(): Promise<ActionState> {
  const t = await getTranslations("servers.backups.errors");
  return { status: "error", message: t("forbidden") };
}

function refresh(current: ServerAccess) {
  revalidatePath(`/servers/${current.server.shortId}/backups` as Route);
}

/** Standardname: Datum und Uhrzeit in der Sprache der Oberfläche */
async function defaultName(): Promise<string> {
  const t = await getTranslations("servers.backups");
  return t("defaultName", { date: new Date() });
}

export async function createBackupAction(_state: ActionState, formData: FormData): Promise<ActionState> {
  const current = await access(formData, "backup.create");
  if (!current) {
    return forbidden();
  }
  const parsed = await parseInput(createSchema, {
    name: formString(formData, "name"),
    targetId: formString(formData, "targetId"),
    ignore: formString(formData, "ignore"),
    locked: formBoolean(formData, "locked"),
  });
  if (!parsed.ok) {
    return parsed.state;
  }
  const ignore = parseBackupIgnore(parsed.data.ignore);
  if (!ignore) {
    const t = await getTranslations("servers.backups.errors");
    return { status: "error", fieldErrors: { ignore: t("ignore") } };
  }
  // Sperren beim Anlegen nur mit dem Recht, Backups zu löschen (Sperre aufheben braucht dasselbe Recht)
  const locked = parsed.data.locked && canServer(current, "backup.delete");
  const result = await createBackup(current, {
    name: parsed.data.name === "" ? await defaultName() : parsed.data.name,
    ignore,
    targetId: parsed.data.targetId === "" ? null : parsed.data.targetId,
    locked,
  });
  refresh(current);
  const t = await getTranslations("servers.backups");
  return resultState(result, t("started"));
}

export async function deleteBackupAction(_state: ActionState, formData: FormData): Promise<ActionState> {
  const current = await access(formData, "backup.delete");
  if (!current) {
    return forbidden();
  }
  const result = await deleteBackup(current, formString(formData, "id"));
  refresh(current);
  const t = await getTranslations("servers.backups");
  return resultState(result, t("deleted"));
}

export async function lockBackupAction(_state: ActionState, formData: FormData): Promise<ActionState> {
  const current = await access(formData, "backup.delete");
  if (!current) {
    return forbidden();
  }
  const locked = formBoolean(formData, "locked");
  const result = await setBackupLocked(current, formString(formData, "id"), locked);
  refresh(current);
  const t = await getTranslations("servers.backups");
  return resultState(result, locked ? t("lockedDone") : t("unlockedDone"));
}

export async function restoreBackupAction(_state: ActionState, formData: FormData): Promise<ActionState> {
  const current = await access(formData, "backup.restore");
  if (!current) {
    return forbidden();
  }
  const result = await restoreBackup(current, formString(formData, "id"), formBoolean(formData, "truncate"));
  refresh(current);
  const t = await getTranslations("servers.backups");
  return resultState(result, t("restoreStarted"));
}

/** Liefert einen Einmal-Link; der Browser lädt das Backup direkt von der Node. */
export async function downloadBackupAction(
  _state: ActionState<{ url: string }>,
  formData: FormData,
): Promise<ActionState<{ url: string }>> {
  const current = await access(formData, "backup.download");
  if (!current) {
    return await forbidden();
  }
  const result = await backupDownloadUrl(current, formString(formData, "id"));
  if (result.status === "ok") {
    return { status: "success", data: result.data };
  }
  return await resultState(result, "");
}
