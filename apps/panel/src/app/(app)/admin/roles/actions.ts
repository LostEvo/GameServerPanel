"use server";

import type { Route } from "next";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { z } from "zod";
import { adminPermissionListSchema } from "@gsp/shared";
import { formString, formStrings, type ActionState } from "@/lib/action-state";
import { requireAdminPermission } from "@/server/auth/guards";
import { deleteRole, saveRole } from "@/server/services/admin-roles";
import { parseInput } from "@/server/validation";

const roleSchema = z.object({
  name: z.string().trim().min(2).max(64),
  description: z
    .string()
    .trim()
    .max(255)
    .transform((value) => (value.length > 0 ? value : null)),
  permissions: adminPermissionListSchema,
});

export async function saveRoleAction(_state: ActionState, formData: FormData): Promise<ActionState> {
  const actor = await requireAdminPermission("roles.manage");
  const t = await getTranslations("admin.roles");
  const id = formString(formData, "id") || null;
  const parsed = await parseInput(roleSchema, {
    name: formString(formData, "name"),
    description: formString(formData, "description"),
    permissions: formStrings(formData, "permissions"),
  });
  if (!parsed.ok) {
    return parsed.state;
  }
  const result = await saveRole(actor, { id, ...parsed.data });
  if (result.status === "error") {
    return result.error === "name_taken"
      ? { status: "error", fieldErrors: { name: t("errors.name_taken") } }
      : { status: "error", message: t(`errors.${result.error}`) };
  }
  revalidatePath("/admin/roles", "layout");
  if (!id) {
    redirect(`/admin/roles/${result.id}` as Route);
  }
  return { status: "success", message: t("saved") };
}

export async function deleteRoleAction(_state: ActionState, formData: FormData): Promise<ActionState> {
  const actor = await requireAdminPermission("roles.manage");
  const t = await getTranslations("admin.roles");
  const deleted = await deleteRole(actor, formString(formData, "id"));
  if (!deleted) {
    return { status: "error", message: t("errors.delete_failed") };
  }
  revalidatePath("/admin/roles", "layout");
  redirect("/admin/roles");
}
