"use server";

import type { Route } from "next";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { z } from "zod";
import { BACKUP_TARGET_TYPES, RETENTION_MAX_COUNT, RETENTION_MAX_DAYS } from "@gsp/shared";
import { formBoolean, formString, type ActionState } from "@/lib/action-state";
import { requireAdminPermission } from "@/server/auth/guards";
import {
  deleteBackupTarget,
  saveBackupTarget,
  type BackupTargetError,
} from "@/server/services/backup-targets";
import { parseInput, zodFieldErrors } from "@/server/validation";

const optionalLimit = (max: number) =>
  z
    .string()
    .trim()
    .transform((value) => (value === "" ? null : Number(value)))
    .pipe(z.number().int().min(1).max(max).nullable());

const targetSchema = z.object({
  name: z.string().trim().min(1).max(64),
  type: z.enum(BACKUP_TARGET_TYPES),
  isDefault: z.boolean(),
  retentionCount: optionalLimit(RETENTION_MAX_COUNT),
  retentionDays: optionalLimit(RETENTION_MAX_DAYS),
});

/** Felder der Zugangsdaten je Typ; alles andere im Formular wird ignoriert. */
const CONFIG_FIELDS: Record<(typeof BACKUP_TARGET_TYPES)[number], readonly string[]> = {
  local: [],
  s3: ["provider", "endpoint", "region", "bucket", "folder", "accessKeyId", "secretAccessKey"],
  sftp: ["host", "port", "user", "password", "privateKey", "folder"],
  onedrive: ["clientId", "clientSecret", "folder"],
  gdrive: ["clientId", "clientSecret", "folder"],
  dropbox: ["clientId", "clientSecret", "folder"],
};

/** Neue OAuth-Ziele starten unverbunden; das Panel ergänzt Token und Konto nach dem Login. */
const OAUTH_DEFAULTS = { token: "", account: "" };

async function errorState(error: BackupTargetError): Promise<ActionState> {
  const t = await getTranslations("admin.backupTargets.errors");
  if (error === "name_taken") {
    return { status: "error", fieldErrors: { name: t(error) } };
  }
  return { status: "error", message: t(error) };
}

export async function saveBackupTargetAction(_state: ActionState, formData: FormData): Promise<ActionState> {
  const actor = await requireAdminPermission("backup-targets.manage");
  const id = formString(formData, "id") || null;
  const parsed = await parseInput(targetSchema, {
    name: formString(formData, "name"),
    type: formString(formData, "type"),
    isDefault: formBoolean(formData, "isDefault"),
    retentionCount: formString(formData, "retentionCount"),
    retentionDays: formString(formData, "retentionDays"),
  });
  if (!parsed.ok) {
    return parsed.state;
  }
  const type = parsed.data.type;
  const config: Record<string, unknown> = { type };
  for (const field of CONFIG_FIELDS[type]) {
    config[field] = formString(formData, field);
  }
  if (type === "onedrive" || type === "gdrive" || type === "dropbox") {
    Object.assign(config, OAUTH_DEFAULTS);
    if (type === "onedrive") {
      Object.assign(config, { driveId: "", driveType: "" });
    }
  }
  const result = await saveBackupTarget(actor, { ...parsed.data, id, config });
  if (result.status === "invalid") {
    return { status: "error", fieldErrors: await zodFieldErrors(result.issues) };
  }
  if (result.status === "error") {
    return errorState(result.error);
  }
  revalidatePath("/admin/backup-targets", "layout");
  if (!id) {
    redirect(`/admin/backup-targets/${result.id}?created=1` as Route);
  }
  const t = await getTranslations("admin.backupTargets");
  return { status: "success", message: t("saved") };
}

export async function deleteBackupTargetAction(
  _state: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const actor = await requireAdminPermission("backup-targets.manage");
  const result = await deleteBackupTarget(actor, formString(formData, "id"));
  if (result.status === "error") {
    return errorState(result.error);
  }
  revalidatePath("/admin/backup-targets");
  redirect("/admin/backup-targets");
}
