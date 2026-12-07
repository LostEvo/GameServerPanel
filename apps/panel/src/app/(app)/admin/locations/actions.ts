"use server";

import { revalidatePath } from "next/cache";
import { getTranslations } from "next-intl/server";
import { z } from "zod";
import { formString, type ActionState } from "@/lib/action-state";
import { requireAdminPermission } from "@/server/auth/guards";
import { deleteLocation, saveLocation } from "@/server/services/locations";
import { parseInput } from "@/server/validation";

const locationSchema = z.object({
  short: z
    .string()
    .trim()
    .min(1)
    .max(32)
    .regex(/^[A-Za-z0-9._-]+$/, { error: "validation.short" }),
  description: z
    .string()
    .trim()
    .max(255)
    .transform((value) => (value.length > 0 ? value : null)),
});

export async function saveLocationAction(_state: ActionState, formData: FormData): Promise<ActionState> {
  const actor = await requireAdminPermission("locations.manage");
  const t = await getTranslations("admin.locations");
  const parsed = await parseInput(locationSchema, {
    short: formString(formData, "short"),
    description: formString(formData, "description"),
  });
  if (!parsed.ok) {
    return parsed.state;
  }
  const id = formString(formData, "id") || null;
  const result = await saveLocation(actor, { id, ...parsed.data });
  if (result.status === "error") {
    return result.error === "short_taken"
      ? { status: "error", fieldErrors: { short: t("errors.short_taken") } }
      : { status: "error", message: t("errors.not_found") };
  }
  revalidatePath("/admin/locations");
  return { status: "success", message: id ? t("saved") : t("created") };
}

export async function deleteLocationAction(_state: ActionState, formData: FormData): Promise<ActionState> {
  const actor = await requireAdminPermission("locations.manage");
  const t = await getTranslations("admin.locations");
  const result = await deleteLocation(actor, formString(formData, "id"));
  if (result.status === "error") {
    return { status: "error", message: t(`errors.${result.error}`) };
  }
  revalidatePath("/admin/locations");
  return { status: "success", message: t("deleted") };
}
