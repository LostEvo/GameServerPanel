"use server";

import type { Route } from "next";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import type { ServerPermission } from "@gsp/shared";
import { formString, type ActionState } from "@/lib/action-state";
import { canServer, requireServerAccess, type ServerAccess } from "@/server/auth/server-access";
import { notificationErrorState, readNotificationForm } from "@/server/notification-form";
import {
  deleteNotificationTarget,
  saveNotificationTarget,
  sendTestNotification,
  type NotificationScope,
} from "@/server/services/notifications";

async function access(formData: FormData, permission: ServerPermission): Promise<ServerAccess | null> {
  const result = await requireServerAccess(formString(formData, "shortId"));
  return canServer(result, permission) ? result : null;
}

function scope(current: ServerAccess): NotificationScope {
  return { kind: "server", serverId: current.server.id };
}

function base(current: ServerAccess): string {
  return `/servers/${current.server.shortId}/notifications`;
}

export async function saveServerNotificationAction(
  _state: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const id = formString(formData, "id") || null;
  const current = await access(formData, id ? "notification.update" : "notification.create");
  if (!current) {
    return notificationErrorState({ status: "forbidden" });
  }
  const parsed = await readNotificationForm(formData, "server", id !== null);
  if (!parsed.ok) {
    return parsed.state;
  }
  const result = await saveNotificationTarget(current.current, scope(current), id, parsed.data);
  if (result.status !== "ok") {
    return notificationErrorState(result);
  }
  revalidatePath(base(current), "layout");
  if (!id) {
    redirect(`${base(current)}/${result.data.id}?created=1` as Route);
  }
  const t = await getTranslations("notifications");
  return { status: "success", message: t("saved") };
}

export async function deleteServerNotificationAction(
  _state: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const current = await access(formData, "notification.delete");
  if (!current) {
    return notificationErrorState({ status: "forbidden" });
  }
  const result = await deleteNotificationTarget(current.current, scope(current), formString(formData, "id"));
  if (result.status !== "ok") {
    return notificationErrorState(result);
  }
  revalidatePath(base(current), "layout");
  redirect(base(current));
}

export async function testServerNotificationAction(
  _state: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const current = await access(formData, "notification.update");
  if (!current) {
    return notificationErrorState({ status: "forbidden" });
  }
  const result = await sendTestNotification(current.current, scope(current), formString(formData, "id"));
  revalidatePath(base(current), "layout");
  const t = await getTranslations("notifications");
  if (result.status === "ok") {
    return { status: "success", message: t("testSent") };
  }
  if (result.status === "failed") {
    return { status: "error", message: t("testFailed", { message: result.message }) };
  }
  return notificationErrorState(result);
}
