"use server";

import type { Route } from "next";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { formString, type ActionState } from "@/lib/action-state";
import { requireAdminPermission } from "@/server/auth/guards";
import { notificationErrorState, readNotificationForm } from "@/server/notification-form";
import {
  deleteNotificationTarget,
  saveNotificationTarget,
  sendTestNotification,
} from "@/server/services/notifications";

const GLOBAL = { kind: "global" } as const;

export async function saveGlobalNotificationAction(
  _state: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const actor = await requireAdminPermission("notifications.manage");
  const id = formString(formData, "id") || null;
  const parsed = await readNotificationForm(formData, "global", id !== null);
  if (!parsed.ok) {
    return parsed.state;
  }
  const result = await saveNotificationTarget(actor, GLOBAL, id, parsed.data);
  if (result.status !== "ok") {
    return notificationErrorState(result);
  }
  revalidatePath("/admin/notifications", "layout");
  if (!id) {
    redirect(`/admin/notifications/${result.data.id}?created=1` as Route);
  }
  const t = await getTranslations("notifications");
  return { status: "success", message: t("saved") };
}

export async function deleteGlobalNotificationAction(
  _state: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const actor = await requireAdminPermission("notifications.manage");
  const result = await deleteNotificationTarget(actor, GLOBAL, formString(formData, "id"));
  if (result.status !== "ok") {
    return notificationErrorState(result);
  }
  revalidatePath("/admin/notifications");
  redirect("/admin/notifications");
}

export async function testGlobalNotificationAction(
  _state: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const actor = await requireAdminPermission("notifications.manage");
  const result = await sendTestNotification(actor, GLOBAL, formString(formData, "id"));
  revalidatePath("/admin/notifications", "layout");
  const t = await getTranslations("notifications");
  if (result.status === "ok") {
    return { status: "success", message: t("testSent") };
  }
  if (result.status === "failed") {
    return { status: "error", message: t("testFailed", { message: result.message }) };
  }
  return notificationErrorState(result);
}
