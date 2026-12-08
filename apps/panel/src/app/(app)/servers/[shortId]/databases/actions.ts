"use server";

import type { Route } from "next";
import { revalidatePath } from "next/cache";
import { getTranslations } from "next-intl/server";
import { databaseCreateSchema, type ServerPermission } from "@gsp/shared";
import { formString, type ActionState } from "@/lib/action-state";
import { canServer, requireServerAccess, type ServerAccess } from "@/server/auth/server-access";
import {
  createDatabase,
  deleteDatabase,
  revealDatabasePassword,
  rotateDatabasePassword,
  type DatabaseResult,
} from "@/server/services/databases";
import { parseInput } from "@/server/validation";

async function access(formData: FormData, permission: ServerPermission): Promise<ServerAccess | null> {
  const result = await requireServerAccess(formString(formData, "shortId"));
  return canServer(result, permission) ? result : null;
}

async function errorState(result: Exclude<DatabaseResult<unknown>, { status: "ok" }> | "forbidden") {
  const t = await getTranslations("servers.databases.errors");
  if (result === "forbidden") {
    return { status: "error", message: t("forbidden") } as const;
  }
  if (result.error === "exists") {
    return { status: "error", fieldErrors: { name: t("exists") } } as const;
  }
  const message = t(result.error);
  return { status: "error", message: result.detail ? `${message} (${result.detail})` : message } as const;
}

function refresh(current: ServerAccess) {
  revalidatePath(`/servers/${current.server.shortId}/databases` as Route);
}

export async function createDatabaseAction(_state: ActionState, formData: FormData): Promise<ActionState> {
  const current = await access(formData, "database.create");
  if (!current) {
    return errorState("forbidden");
  }
  const parsed = await parseInput(databaseCreateSchema, {
    name: formString(formData, "name"),
    remote: formString(formData, "remote") || "%",
  });
  if (!parsed.ok) {
    return parsed.state;
  }
  const result = await createDatabase(current, parsed.data);
  refresh(current);
  if (result.status !== "ok") {
    return errorState(result);
  }
  const t = await getTranslations("servers.databases");
  return { status: "success", message: t("created") };
}

export async function deleteDatabaseAction(_state: ActionState, formData: FormData): Promise<ActionState> {
  const current = await access(formData, "database.delete");
  if (!current) {
    return errorState("forbidden");
  }
  const result = await deleteDatabase(current, formString(formData, "id"));
  refresh(current);
  if (result.status !== "ok") {
    return errorState(result);
  }
  const t = await getTranslations("servers.databases");
  return { status: "success", message: t("deleted") };
}

export async function rotateDatabasePasswordAction(
  _state: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const current = await access(formData, "database.update");
  if (!current) {
    return errorState("forbidden");
  }
  const result = await rotateDatabasePassword(current, formString(formData, "id"));
  if (result.status !== "ok") {
    return errorState(result);
  }
  const t = await getTranslations("servers.databases");
  return { status: "success", message: t("rotated") };
}

/** Passwort zum Anzeigen; nur mit database.view-password */
export async function revealDatabasePasswordAction(
  _state: ActionState<{ password: string }>,
  formData: FormData,
): Promise<ActionState<{ password: string }>> {
  const current = await access(formData, "database.view-password");
  if (!current) {
    return errorState("forbidden");
  }
  const result = await revealDatabasePassword(current, formString(formData, "id"));
  if (result.status !== "ok") {
    return errorState(result);
  }
  return { status: "success", data: result.data };
}
