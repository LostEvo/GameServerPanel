"use server";

import { revalidatePath } from "next/cache";
import { getTranslations } from "next-intl/server";
import { formBoolean, formString, type ActionState } from "@/lib/action-state";
import { requireAdminPermission } from "@/server/auth/guards";
import {
  requestPanelUpdate,
  setAutoUpdateDaemons,
  updateAllNodeDaemons,
  updateNodeDaemon,
} from "@/server/services/updates";

const PATH = "/admin/updates";

async function panelRequest(action: "check" | "update"): Promise<ActionState> {
  const actor = await requireAdminPermission("system.update");
  const t = await getTranslations("admin.updates");
  const result = await requestPanelUpdate(actor, action);
  revalidatePath(PATH);
  if (result.status === "error") {
    return { status: "error", message: t(`errors.${result.error}`) };
  }
  return { status: "success", message: t(action === "check" ? "checkQueued" : "updateQueued") };
}

export async function checkPanelUpdateAction(): Promise<ActionState> {
  return panelRequest("check");
}

export async function runPanelUpdateAction(): Promise<ActionState> {
  return panelRequest("update");
}

export async function updateNodeAction(_state: ActionState, formData: FormData): Promise<ActionState> {
  const actor = await requireAdminPermission("system.update");
  const t = await getTranslations("admin.updates");
  const result = await updateNodeDaemon(actor, formString(formData, "nodeId"));
  revalidatePath(PATH);
  if (result.status === "error") {
    return { status: "error", message: t(`errors.${result.error}`) };
  }
  if (result.error !== null) {
    return { status: "error", message: t("nodeFailed", { error: result.error }) };
  }
  return { status: "success", message: t("nodeStarted") };
}

export async function updateAllNodesAction(): Promise<ActionState> {
  const actor = await requireAdminPermission("system.update");
  const t = await getTranslations("admin.updates");
  const result = await updateAllNodeDaemons(actor);
  revalidatePath(PATH);
  if (result.failed > 0) {
    return { status: "error", message: t("allPartial", result) };
  }
  return { status: "success", message: t("allStarted", { started: result.started }) };
}

export async function setAutoUpdateAction(_state: ActionState, formData: FormData): Promise<ActionState> {
  const actor = await requireAdminPermission("system.update");
  const t = await getTranslations("admin.updates");
  await setAutoUpdateDaemons(actor, formBoolean(formData, "enabled"));
  revalidatePath(PATH);
  return { status: "success", message: t("autoSaved") };
}
