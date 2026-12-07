"use server";

import type { Route } from "next";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { z } from "zod";
import {
  checkRules,
  dockerImageSchema,
  eggDefinitionSchema,
  eggVariableSchema,
  EGG_FILE_MAX_BYTES,
} from "@gsp/shared";
import { formBoolean, formString, type ActionState } from "@/lib/action-state";
import { requireAdminPermission } from "@/server/auth/guards";
import {
  createEgg,
  deleteEgg,
  deleteEggVariable,
  deleteNest,
  exportEgg,
  importEgg,
  saveEggVariable,
  saveNest,
  updateEgg,
  type EggExportFormat,
  type EggImportFailure,
  type EggPatch,
} from "@/server/services/eggs";
import { requestTime } from "@/server/request";
import { parseInput } from "@/server/validation";

const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .transform((value) => (value.length > 0 ? value : null));

/** Eine Angabe pro Zeile, leere Zeilen werden ignoriert. */
function lines(value: string): string[] {
  return value
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

function revalidateEgg(id: string): void {
  revalidatePath("/admin/eggs");
  revalidatePath(`/admin/eggs/${id}`, "layout");
}

// ───────────────────────────── Nests ─────────────────────────────

const nestSchema = z.object({
  name: z.string().trim().min(1).max(64),
  author: z.string().trim().min(1).max(191),
  description: optionalText(2000),
});

export async function saveNestAction(_state: ActionState, formData: FormData): Promise<ActionState> {
  const actor = await requireAdminPermission("eggs.manage");
  const t = await getTranslations("admin.nests");
  const parsed = await parseInput(nestSchema, {
    name: formString(formData, "name"),
    author: formString(formData, "author"),
    description: formString(formData, "description"),
  });
  if (!parsed.ok) {
    return parsed.state;
  }
  const id = formString(formData, "id") || null;
  const result = await saveNest(actor, { id, ...parsed.data });
  if (result.status === "error") {
    return result.error === "name_taken"
      ? { status: "error", fieldErrors: { name: t("errors.name_taken") } }
      : { status: "error", message: t("errors.not_found") };
  }
  revalidatePath("/admin/eggs");
  return { status: "success", message: id ? t("saved") : t("created") };
}

export async function deleteNestAction(_state: ActionState, formData: FormData): Promise<ActionState> {
  const actor = await requireAdminPermission("eggs.manage");
  const t = await getTranslations("admin.nests");
  const result = await deleteNest(actor, formString(formData, "id"));
  if (result.status === "error") {
    return { status: "error", message: t(`errors.${result.error}`) };
  }
  revalidatePath("/admin/eggs");
  return { status: "success", message: t("deleted") };
}

// ───────────────────────────── Import / Export ─────────────────────────────

async function importErrorState(error: EggImportFailure): Promise<ActionState<never>> {
  const t = await getTranslations("admin.eggs.import.errors");
  const detail = "detail" in error ? error.detail : "";
  const message = t(error.code, { detail });
  if (error.code === "nest_not_found") {
    return { status: "error", fieldErrors: { nestId: message } };
  }
  if (error.code === "egg_not_found") {
    return { status: "error", fieldErrors: { targetEggId: message } };
  }
  return { status: "error", fieldErrors: { file: message } };
}

export async function importEggAction(_state: ActionState, formData: FormData): Promise<ActionState> {
  const actor = await requireAdminPermission("eggs.manage");
  const t = await getTranslations("admin.eggs.import");
  const file = formData.get("file");
  let text = formString(formData, "text").trim();
  if (file instanceof File && file.size > 0) {
    if (file.size > EGG_FILE_MAX_BYTES) {
      return importErrorState({ code: "too_large" });
    }
    text = await file.text();
  }
  if (text.length === 0) {
    return { status: "error", fieldErrors: { file: t("errors.empty") } };
  }
  const targetEggId = formString(formData, "targetEggId") || null;
  const result = await importEgg(actor, { text, nestId: formString(formData, "nestId"), targetEggId });
  if (!result.ok) {
    return importErrorState(result.error);
  }
  revalidateEgg(result.eggId);
  if (result.created) {
    redirect(`/admin/eggs/${result.eggId}?imported=1` as Route);
  }
  return {
    status: "success",
    message: t("updated", {
      created: result.variables.created,
      updated: result.variables.updated,
      removed: result.variables.removed,
    }),
  };
}

export type EggExportResult =
  { ok: true; filename: string; content: string } | { ok: false; message: string };

/** Liefert die Datei als Text; der Browser speichert sie als Download. */
export async function exportEggAction(id: string, format: EggExportFormat): Promise<EggExportResult> {
  await requireAdminPermission("eggs.read");
  const result = await exportEgg(
    id,
    format === "pelican" ? "pelican" : "pterodactyl",
    new Date(requestTime()),
  );
  if (!result) {
    const t = await getTranslations("admin.eggs.errors");
    return { ok: false, message: t("not_found") };
  }
  return { ok: true, ...result };
}

// ───────────────────────────── Eggs ─────────────────────────────

const newEggSchema = z.object({
  nestId: z.string().min(1).max(32),
  name: eggDefinitionSchema.shape.name,
  author: eggDefinitionSchema.shape.author,
  description: z.string().trim().max(65_535),
  dockerImage: dockerImageSchema,
  startup: eggDefinitionSchema.shape.startup,
  stopCommand: eggDefinitionSchema.shape.stopCommand,
});

export async function createEggAction(_state: ActionState, formData: FormData): Promise<ActionState> {
  const actor = await requireAdminPermission("eggs.manage");
  const parsed = await parseInput(newEggSchema, {
    nestId: formString(formData, "nestId"),
    name: formString(formData, "name"),
    author: formString(formData, "author"),
    description: formString(formData, "description"),
    dockerImage: formString(formData, "dockerImage"),
    startup: formString(formData, "startup"),
    stopCommand: formString(formData, "stopCommand"),
  });
  if (!parsed.ok) {
    return parsed.state;
  }
  const result = await createEgg(actor, parsed.data);
  if (result.status === "error") {
    const t = await getTranslations("admin.eggs.errors");
    return result.error === "name_taken"
      ? { status: "error", fieldErrors: { name: t("name_taken") } }
      : { status: "error", fieldErrors: { nestId: t("nest_not_found") } };
  }
  revalidatePath("/admin/eggs");
  redirect(`/admin/eggs/${result.id}/startup` as Route);
}

async function applyPatch(
  formData: FormData,
  patch: EggPatch,
  section: string,
  nestId?: string,
): Promise<ActionState> {
  const actor = await requireAdminPermission("eggs.manage");
  const t = await getTranslations("admin.eggs");
  const id = formString(formData, "id");
  const result = await updateEgg(actor, id, patch, { section, nestId });
  if (result.status === "error") {
    if (result.error === "name_taken") {
      return { status: "error", fieldErrors: { name: t("errors.name_taken") } };
    }
    if (result.error === "nest_not_found") {
      return { status: "error", fieldErrors: { nestId: t("errors.nest_not_found") } };
    }
    return { status: "error", message: t("errors.not_found") };
  }
  revalidateEgg(id);
  return { status: "success", message: t("saved") };
}

const generalSchema = z.object({
  nestId: z.string().min(1).max(32),
  name: eggDefinitionSchema.shape.name,
  author: eggDefinitionSchema.shape.author,
  description: z.string().trim().max(65_535),
  features: eggDefinitionSchema.shape.features,
  fileDenylist: eggDefinitionSchema.shape.fileDenylist,
  forceOutgoingIp: z.boolean(),
  updateUrl: z.union([z.literal(""), eggDefinitionSchema.shape.updateUrl.unwrap()]),
});

export async function updateEggGeneralAction(_state: ActionState, formData: FormData): Promise<ActionState> {
  await requireAdminPermission("eggs.manage");
  const parsed = await parseInput(generalSchema, {
    nestId: formString(formData, "nestId"),
    name: formString(formData, "name"),
    author: formString(formData, "author"),
    description: formString(formData, "description"),
    features: lines(formString(formData, "features")),
    fileDenylist: lines(formString(formData, "fileDenylist")),
    forceOutgoingIp: formBoolean(formData, "forceOutgoingIp"),
    updateUrl: formString(formData, "updateUrl").trim(),
  });
  if (!parsed.ok) {
    return parsed.state;
  }
  const { nestId, updateUrl, ...rest } = parsed.data;
  return applyPatch(formData, { ...rest, updateUrl: updateUrl === "" ? null : updateUrl }, "general", nestId);
}

const startupSchema = z.object({
  startup: eggDefinitionSchema.shape.startup,
  stopCommand: eggDefinitionSchema.shape.stopCommand,
  dockerImages: eggDefinitionSchema.shape.dockerImages,
});

/** Docker-Images im Pterodactyl-Textformat: "Anzeigename|Image" oder nur "Image" je Zeile. */
function parseDockerImages(
  value: string,
): { ok: true; images: Record<string, string> } | { ok: false; duplicate: string } {
  const images: Record<string, string> = {};
  for (const line of lines(value)) {
    const separator = line.indexOf("|");
    const label = separator >= 0 ? line.slice(0, separator).trim() : line;
    const image = separator >= 0 ? line.slice(separator + 1).trim() : line;
    if (label in images) {
      return { ok: false, duplicate: label };
    }
    images[label] = image;
  }
  return { ok: true, images };
}

export async function updateEggStartupAction(_state: ActionState, formData: FormData): Promise<ActionState> {
  await requireAdminPermission("eggs.manage");
  const images = parseDockerImages(formString(formData, "dockerImages"));
  if (!images.ok) {
    const t = await getTranslations("admin.eggs.errors");
    return {
      status: "error",
      fieldErrors: { dockerImages: t("image_label_duplicate", { label: images.duplicate }) },
    };
  }
  const parsed = await parseInput(startupSchema, {
    startup: formString(formData, "startup"),
    stopCommand: formString(formData, "stopCommand"),
    dockerImages: images.images,
  });
  if (!parsed.ok) {
    const fieldErrors = parsed.state.status === "error" ? (parsed.state.fieldErrors ?? {}) : {};
    // Fehler einzelner Images (dockerImages.<Label>) gehören zum Textfeld
    const imageError = Object.entries(fieldErrors).find(([key]) => key.startsWith("dockerImages"));
    if (imageError) {
      return { status: "error", fieldErrors: { ...fieldErrors, dockerImages: imageError[1] } };
    }
    return parsed.state;
  }
  return applyPatch(formData, parsed.data, "startup");
}

const installSchema = z.object({
  installContainer: eggDefinitionSchema.shape.installContainer,
  installEntrypoint: eggDefinitionSchema.shape.installEntrypoint,
  installScript: eggDefinitionSchema.shape.installScript,
});

export async function updateEggInstallAction(_state: ActionState, formData: FormData): Promise<ActionState> {
  await requireAdminPermission("eggs.manage");
  const parsed = await parseInput(installSchema, {
    installContainer: formString(formData, "installContainer"),
    installEntrypoint: formString(formData, "installEntrypoint"),
    installScript: formString(formData, "installScript"),
  });
  if (!parsed.ok) {
    return parsed.state;
  }
  return applyPatch(formData, parsed.data, "install");
}

const CONFIG_FIELDS = ["configFiles", "startupDetection", "configLogs"] as const;

export async function updateEggConfigAction(_state: ActionState, formData: FormData): Promise<ActionState> {
  await requireAdminPermission("eggs.manage");
  const t = await getTranslations("admin.eggs.errors");
  const values: Partial<Record<(typeof CONFIG_FIELDS)[number], Record<string, unknown>>> = {};
  const fieldErrors: Record<string, string> = {};
  for (const field of CONFIG_FIELDS) {
    const raw = formString(formData, field).trim();
    if (raw === "") {
      values[field] = {};
      continue;
    }
    try {
      const parsed: unknown = JSON.parse(raw);
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
        fieldErrors[field] = t("json_object");
      } else {
        values[field] = parsed as Record<string, unknown>;
      }
    } catch (error) {
      fieldErrors[field] = t("json_invalid", { detail: error instanceof Error ? error.message : "" });
    }
  }
  if (Object.keys(fieldErrors).length > 0) {
    return { status: "error", fieldErrors };
  }
  return applyPatch(formData, values, "config");
}

export async function deleteEggAction(_state: ActionState, formData: FormData): Promise<ActionState> {
  const actor = await requireAdminPermission("eggs.manage");
  const result = await deleteEgg(actor, formString(formData, "id"));
  if (result.status === "error") {
    const t = await getTranslations("admin.eggs.errors");
    return { status: "error", message: t(result.error) };
  }
  revalidatePath("/admin/eggs");
  redirect("/admin/eggs?deleted=1");
}

// ───────────────────────────── Variablen ─────────────────────────────

const variableSchema = eggVariableSchema.omit({ sort: true }).extend({
  sort: z.union([z.literal("").transform(() => null), z.coerce.number().int().min(0).max(10_000)]),
});

export async function saveEggVariableAction(_state: ActionState, formData: FormData): Promise<ActionState> {
  const actor = await requireAdminPermission("eggs.manage");
  const t = await getTranslations("admin.eggs.variables");
  const parsed = await parseInput(variableSchema, {
    name: formString(formData, "name"),
    description: formString(formData, "description").trim(),
    envName: formString(formData, "envName"),
    defaultValue: formString(formData, "defaultValue"),
    userViewable: formBoolean(formData, "userViewable"),
    userEditable: formBoolean(formData, "userEditable"),
    rules: formString(formData, "rules"),
    sort: formString(formData, "sort").trim(),
  });
  if (!parsed.ok) {
    return parsed.state;
  }
  const check = checkRules(parsed.data.rules);
  if (check.unknown.length > 0 || check.invalid.length > 0) {
    return {
      status: "error",
      fieldErrors: {
        rules:
          check.invalid.length > 0
            ? t("errors.rules_invalid", { rules: check.invalid.join(", ") })
            : t("errors.rules_unknown", { rules: check.unknown.join(", ") }),
      },
    };
  }
  const eggId = formString(formData, "eggId");
  const variableId = formString(formData, "variableId") || null;
  const result = await saveEggVariable(actor, eggId, variableId, parsed.data);
  if (result.status === "error") {
    return result.error === "env_taken"
      ? { status: "error", fieldErrors: { envName: t("errors.env_taken") } }
      : { status: "error", message: t("errors.not_found") };
  }
  revalidateEgg(eggId);
  return { status: "success", message: variableId ? t("saved") : t("created") };
}

export async function deleteEggVariableAction(_state: ActionState, formData: FormData): Promise<ActionState> {
  const actor = await requireAdminPermission("eggs.manage");
  const t = await getTranslations("admin.eggs.variables");
  const eggId = formString(formData, "eggId");
  const result = await deleteEggVariable(actor, eggId, formString(formData, "variableId"));
  if (result.status === "error") {
    return { status: "error", message: t("errors.not_found") };
  }
  revalidateEgg(eggId);
  return { status: "success", message: t("deleted") };
}
