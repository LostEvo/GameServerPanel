"use server";

import type { Route } from "next";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { z } from "zod";
import { emailSchema, passwordSchema, usernameSchema } from "@gsp/shared";
import { formBoolean, formString, type ActionState } from "@/lib/action-state";
import { requireAdminPermission } from "@/server/auth/guards";
import {
  createResetLinkByAdmin,
  createUserByAdmin,
  deleteUserByAdmin,
  resetUserTwoFactor,
  revokeSessionsByAdmin,
  updateUserByAdmin,
  type AdminUserError,
} from "@/server/services/admin-users";
import { parseInput } from "@/server/validation";

/** Wert der Rollenauswahl ohne Rolle (Radix Select erlaubt keinen leeren Wert). */
const NO_ROLE = "none";

const displayNameSchema = z
  .string()
  .trim()
  .max(64)
  .transform((value) => (value.length > 0 ? value : null));

const roleIdSchema = z
  .string()
  .max(32)
  .transform((value) => (value === NO_ROLE || value === "" ? null : value));

async function errorState(error: AdminUserError): Promise<ActionState<never>> {
  const t = await getTranslations("admin.users.errors");
  if (error === "email_taken") {
    return { status: "error", fieldErrors: { email: t(error) } };
  }
  if (error === "username_taken") {
    return { status: "error", fieldErrors: { username: t(error) } };
  }
  return { status: "error", message: t(error) };
}

const createSchema = z.object({
  email: emailSchema,
  username: usernameSchema,
  displayName: displayNameSchema,
  password: z.union([z.literal(""), passwordSchema]).transform((value) => (value === "" ? null : value)),
  rootAdmin: z.boolean(),
  adminRoleId: roleIdSchema,
});

export async function createUserAction(
  _state: ActionState<{ userId: string; setupUrl: string | null }>,
  formData: FormData,
): Promise<ActionState<{ userId: string; setupUrl: string | null }>> {
  const actor = await requireAdminPermission("users.manage");
  const parsed = await parseInput(createSchema, {
    email: formString(formData, "email"),
    username: formString(formData, "username"),
    displayName: formString(formData, "displayName"),
    password: formString(formData, "password"),
    rootAdmin: formBoolean(formData, "rootAdmin"),
    adminRoleId: formString(formData, "adminRoleId"),
  });
  if (!parsed.ok) {
    return parsed.state;
  }
  const result = await createUserByAdmin(actor, parsed.data);
  if (result.status === "error") {
    return errorState(result.error);
  }
  revalidatePath("/admin/users");
  if (!result.setupUrl) {
    redirect(`/admin/users/${result.userId}` as Route);
  }
  const t = await getTranslations("admin.users");
  return {
    status: "success",
    message: t("created"),
    data: { userId: result.userId, setupUrl: result.setupUrl },
  };
}

const updateSchema = z.object({
  email: emailSchema,
  username: usernameSchema,
  displayName: displayNameSchema,
  suspended: z.boolean(),
  rootAdmin: z.boolean(),
  adminRoleId: roleIdSchema,
  emailVerified: z.boolean(),
});

export async function updateUserAction(_state: ActionState, formData: FormData): Promise<ActionState> {
  const actor = await requireAdminPermission("users.manage");
  const userId = formString(formData, "userId");
  const parsed = await parseInput(updateSchema, {
    email: formString(formData, "email"),
    username: formString(formData, "username"),
    displayName: formString(formData, "displayName"),
    suspended: formBoolean(formData, "suspended"),
    rootAdmin: formBoolean(formData, "rootAdmin"),
    adminRoleId: formString(formData, "adminRoleId"),
    emailVerified: formBoolean(formData, "emailVerified"),
  });
  if (!parsed.ok) {
    return parsed.state;
  }
  const result = await updateUserByAdmin(actor, userId, parsed.data);
  if (result.status === "error") {
    return errorState(result.error);
  }
  revalidatePath("/admin/users", "layout");
  const t = await getTranslations("admin.users");
  return { status: "success", message: t("saved") };
}

export async function deleteUserAction(_state: ActionState, formData: FormData): Promise<ActionState> {
  const actor = await requireAdminPermission("users.manage");
  const result = await deleteUserByAdmin(actor, formString(formData, "userId"));
  if (result.status === "error") {
    return errorState(result.error);
  }
  revalidatePath("/admin/users");
  redirect("/admin/users");
}

export async function resetTwoFactorAction(_state: ActionState, formData: FormData): Promise<ActionState> {
  const actor = await requireAdminPermission("users.manage");
  const userId = formString(formData, "userId");
  const result = await resetUserTwoFactor(actor, userId);
  if (result.status === "error") {
    return errorState(result.error);
  }
  revalidatePath(`/admin/users/${userId}`);
  const t = await getTranslations("admin.users");
  return { status: "success", message: t("twoFactorReset") };
}

export async function revokeUserSessionsAction(
  _state: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const actor = await requireAdminPermission("users.manage");
  const userId = formString(formData, "userId");
  const result = await revokeSessionsByAdmin(actor, userId);
  if (result.status === "error") {
    return errorState(result.error);
  }
  revalidatePath(`/admin/users/${userId}`);
  const t = await getTranslations("admin.users");
  return { status: "success", message: t("sessionsRevoked") };
}

export async function createResetLinkAction(
  _state: ActionState<string>,
  formData: FormData,
): Promise<ActionState<string>> {
  const actor = await requireAdminPermission("users.manage");
  const result = await createResetLinkByAdmin(actor, formString(formData, "userId"));
  if (result.status === "error") {
    return errorState(result.error);
  }
  const t = await getTranslations("admin.users");
  return { status: "success", message: t("resetLinkCreated"), data: result.url };
}
