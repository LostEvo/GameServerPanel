"use server";

import type { Route } from "next";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { emailSchema, isServerPermission } from "@gsp/shared";
import { formString, formStrings, type ActionState } from "@/lib/action-state";
import { canServer, requireServerAccess } from "@/server/auth/server-access";
import {
  addSubuser,
  getSubuser,
  removeSubuser,
  updateSubuser,
  type SubuserError,
} from "@/server/services/subusers";

/** Fehler zur E-Mail-Adresse erscheinen beim Hinzufügen am Feld, sonst oben im Formular. */
async function errorState(error: SubuserError | "forbidden", emailField = false): Promise<ActionState> {
  const t = await getTranslations("servers.users.errors");
  if (
    emailField &&
    (error === "user_not_found" || error === "owner" || error === "self" || error === "exists")
  ) {
    return { status: "error", fieldErrors: { email: t(error) } };
  }
  return { status: "error", message: t(error) };
}

function requestedPermissions(formData: FormData) {
  return formStrings(formData, "permissions").filter(isServerPermission);
}

export async function addSubuserAction(_state: ActionState, formData: FormData): Promise<ActionState> {
  const shortId = formString(formData, "shortId");
  const access = await requireServerAccess(shortId);
  if (!canServer(access, "user.create")) {
    return errorState("forbidden");
  }
  const email = emailSchema.safeParse(formString(formData, "email"));
  if (!email.success) {
    const t = await getTranslations("validation");
    return { status: "error", fieldErrors: { email: t("email") } };
  }
  const result = await addSubuser(access, email.data, requestedPermissions(formData));
  if (result.status === "error") {
    return errorState(result.error, true);
  }
  revalidatePath(`/servers/${shortId}/users` as Route, "layout");
  redirect(`/servers/${shortId}/users` as Route);
}

export async function updateSubuserAction(_state: ActionState, formData: FormData): Promise<ActionState> {
  const shortId = formString(formData, "shortId");
  const access = await requireServerAccess(shortId);
  if (!canServer(access, "user.update")) {
    return errorState("forbidden");
  }
  const result = await updateSubuser(access, formString(formData, "id"), requestedPermissions(formData));
  if (result.status === "error") {
    return errorState(result.error);
  }
  revalidatePath(`/servers/${shortId}/users` as Route, "layout");
  const t = await getTranslations("servers.users");
  return { status: "success", message: t("saved") };
}

/** Entfernen: mit user.delete, oder ein Sub-User verlässt den Server selbst. */
export async function removeSubuserAction(_state: ActionState, formData: FormData): Promise<ActionState> {
  const shortId = formString(formData, "shortId");
  const access = await requireServerAccess(shortId);
  const id = formString(formData, "id");
  const subuser = await getSubuser(access.server.id, id);
  const leaving = subuser !== null && subuser.userId === access.current.user.id;
  if (!canServer(access, "user.delete") && !leaving) {
    return errorState("forbidden");
  }
  const result = await removeSubuser(access, id);
  if (result.status === "error") {
    return errorState(result.error);
  }
  if (leaving) {
    revalidatePath("/servers", "layout");
    redirect("/servers");
  }
  revalidatePath(`/servers/${shortId}/users` as Route, "layout");
  redirect(`/servers/${shortId}/users` as Route);
}
