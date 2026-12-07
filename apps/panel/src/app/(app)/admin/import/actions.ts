"use server";

import type { Route } from "next";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { z } from "zod";
import { importChoicesSchema, pelicanApiKeySchema, pelicanUrlSchema, type ImportChoices } from "@gsp/shared";
import { formString, type ActionState } from "@/lib/action-state";
import { requireAdminPermission } from "@/server/auth/guards";
import { daemonFailureMessage } from "@/server/server-messages";
import {
  applyImport,
  completeImportRun,
  discardImportRun,
  moveServerFiles,
  readPelican,
  saveImportChoices,
  type ImportError,
  type ImportResult,
} from "@/server/services/pelican-import";
import { parseInput } from "@/server/validation";

/** Liste aus `SELECT email, password FROM users`; großzügig, aber begrenzt */
const MAX_HASH_LIST_LENGTH = 2 * 1024 * 1024;

const readSchema = z.object({
  url: pelicanUrlSchema,
  apiKey: pelicanApiKeySchema,
  passwordHashes: z.string().max(MAX_HASH_LIST_LENGTH),
});

const runIdSchema = z.string().min(1).max(32);

function revalidateRun(id: string): void {
  revalidatePath("/admin/import");
  revalidatePath(`/admin/import/${id}`);
}

async function errorState(result: Extract<ImportResult<unknown>, { ok: false }>): Promise<ActionState> {
  if (result.error === "daemon" && result.daemon) {
    const message = await daemonFailureMessage(result.daemon);
    return { status: "error", message: result.detail ? `${result.detail}: ${message}` : message };
  }
  const t = await getTranslations("admin.import.errors");
  return { status: "error", message: t(result.error satisfies ImportError, { detail: result.detail ?? "" }) };
}

/** Liest Pelican aus und öffnet die Vorschau des neuen Laufs. */
export async function readPelicanAction(_state: ActionState, formData: FormData): Promise<ActionState> {
  const actor = await requireAdminPermission("import.run");
  const parsed = await parseInput(readSchema, {
    url: formString(formData, "url"),
    apiKey: formString(formData, "apiKey"),
    passwordHashes: formString(formData, "passwordHashes"),
  });
  if (!parsed.ok) {
    return parsed.state;
  }
  const result = await readPelican(actor, parsed.data);
  if (!result.ok) {
    const t = await getTranslations("admin.import.pelicanErrors");
    const message = t(result.kind, { status: result.status ?? 0 });
    return result.kind === "unauthorized" || result.kind === "forbidden"
      ? { status: "error", fieldErrors: { apiKey: message } }
      : { status: "error", fieldErrors: { url: message } };
  }
  revalidatePath("/admin/import");
  redirect(`/admin/import/${result.runId}` as Route);
}

/** Speichert die Zuordnung von Nodes und Eggs sowie die Auswahl der Server; die Vorschau rechnet neu. */
export async function saveImportChoicesAction(runId: string, choices: ImportChoices): Promise<ActionState> {
  await requireAdminPermission("import.run");
  const id = runIdSchema.safeParse(runId);
  const parsed = importChoicesSchema.safeParse(choices);
  if (!id.success || !parsed.success) {
    const t = await getTranslations("admin.import.errors");
    return { status: "error", message: t("invalid_state") };
  }
  const result = await saveImportChoices(id.data, parsed.data);
  if (!result.ok) {
    return errorState(result);
  }
  revalidatePath(`/admin/import/${id.data}`);
  return { status: "success" };
}

export async function applyImportAction(_state: ActionState, formData: FormData): Promise<ActionState> {
  const actor = await requireAdminPermission("import.run");
  const id = formString(formData, "runId");
  const result = await applyImport(actor, id);
  if (!result.ok) {
    revalidateRun(id);
    return errorState(result);
  }
  revalidateRun(id);
  revalidatePath("/admin/servers");
  const t = await getTranslations("admin.import");
  return {
    status: "success",
    message:
      result.data.pending > 0
        ? `${t("applied", { count: result.data.servers })} ${t("appliedPending", { count: result.data.pending })}`
        : t("applied", { count: result.data.servers }),
  };
}

export async function discardImportAction(_state: ActionState, formData: FormData): Promise<ActionState> {
  const actor = await requireAdminPermission("import.run");
  const result = await discardImportRun(actor, formString(formData, "runId"));
  if (!result.ok) {
    return errorState(result);
  }
  revalidatePath("/admin/import");
  redirect("/admin/import");
}

export async function moveFilesAction(_state: ActionState, formData: FormData): Promise<ActionState> {
  const actor = await requireAdminPermission("import.run");
  const runId = formString(formData, "runId");
  const direction = formString(formData, "direction") === "revert" ? "revert" : "import";
  const result = await moveServerFiles(actor, runId, formString(formData, "serverId"), direction);
  revalidateRun(runId);
  if (!result.ok) {
    return errorState(result);
  }
  const t = await getTranslations("admin.import.dashboard");
  return { status: "success", message: t(direction === "import" ? "importStarted" : "revertStarted") };
}

export async function completeImportAction(_state: ActionState, formData: FormData): Promise<ActionState> {
  const actor = await requireAdminPermission("import.run");
  const runId = formString(formData, "runId");
  const result = await completeImportRun(actor, runId);
  revalidateRun(runId);
  if (!result.ok) {
    return errorState(result);
  }
  const t = await getTranslations("admin.import.dashboard");
  return { status: "success", message: t("completed") };
}
