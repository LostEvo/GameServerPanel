"use server";

import type { Route } from "next";
import { revalidatePath } from "next/cache";
import { getTranslations } from "next-intl/server";
import { POWER_ACTIONS, type PowerAction } from "@gsp/shared";
import { formString, type ActionState } from "@/lib/action-state";
import { readVariableFields } from "@/lib/server-form";
import { POWER_PERMISSIONS } from "@/lib/server-state";
import { canServer, requireServerAccess } from "@/server/auth/server-access";
import { savedState, serverErrorMessage, variableFieldErrors } from "@/server/server-messages";
import { reinstallServer, sendPowerAction, updateServerStartup } from "@/server/services/servers";

async function forbiddenState(): Promise<ActionState> {
  const t = await getTranslations("servers.errors");
  return { status: "error", message: t("forbidden") };
}

/** Start, Stopp, Neustart oder Kill; prüft das passende Server-Recht. */
export async function powerServerAction(shortId: string, action: PowerAction): Promise<ActionState> {
  if (!(POWER_ACTIONS as readonly string[]).includes(action)) {
    return forbiddenState();
  }
  const access = await requireServerAccess(shortId);
  if (!canServer(access, POWER_PERMISSIONS[action])) {
    return forbiddenState();
  }
  const result = await sendPowerAction(access.current, access.server.id, action);
  if (result.status !== "ok") {
    return {
      status: "error",
      message: result.status === "error" ? await serverErrorMessage(result.error, result.daemon) : undefined,
    };
  }
  const t = await getTranslations("servers.power");
  return { status: "success", message: t(`sent.${action}`) };
}

export async function updateVariablesAction(_state: ActionState, formData: FormData): Promise<ActionState> {
  const shortId = formString(formData, "shortId");
  const access = await requireServerAccess(shortId);
  if (!canServer(access, "startup.update")) {
    return forbiddenState();
  }
  const result = await updateServerStartup(
    access.current,
    access.server.id,
    { variables: readVariableFields(formData) },
    { editableOnly: access.role !== "admin", event: "server:startup.updated" },
  );
  if (result.status === "invalid_variables") {
    return { status: "error", fieldErrors: await variableFieldErrors(result.violations) };
  }
  if (result.status === "error") {
    return { status: "error", message: await serverErrorMessage(result.error, result.daemon) };
  }
  revalidatePath(`/servers/${shortId}` as Route, "layout");
  const t = await getTranslations("servers.startup");
  return savedState(t("saved"), result.pending);
}

export async function reinstallOwnServerAction(
  _state: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const shortId = formString(formData, "shortId");
  const access = await requireServerAccess(shortId);
  if (!canServer(access, "settings.reinstall")) {
    return forbiddenState();
  }
  const result = await reinstallServer(access.current, access.server.id, "server:reinstall");
  if (result.status !== "ok") {
    return {
      status: "error",
      message: result.status === "error" ? await serverErrorMessage(result.error, result.daemon) : undefined,
    };
  }
  revalidatePath(`/servers/${shortId}` as Route, "layout");
  const t = await getTranslations("servers.manage");
  return { status: "success", message: t("reinstallStarted") };
}
