"use server";

import type { Route } from "next";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { z } from "zod";
import { databaseHostSchema } from "@gsp/shared";
import { formString, type ActionState } from "@/lib/action-state";
import { requireAdminPermission } from "@/server/auth/guards";
import {
  deleteDatabaseHost,
  saveDatabaseHost,
  type DatabaseHostResult,
} from "@/server/services/database-hosts";
import { parseInput } from "@/server/validation";

const formSchema = databaseHostSchema.extend({
  maxDatabases: z
    .string()
    .trim()
    .transform((value) => (value === "" ? null : Number(value)))
    .pipe(z.number().int().min(0).max(100_000).nullable()),
  nodeId: z
    .string()
    .transform((value) => (value === "" || value === "none" ? null : value))
    .pipe(z.string().max(32).nullable()),
});

async function errorState(
  result: Exclude<DatabaseHostResult<unknown>, { status: "ok" }>,
): Promise<ActionState> {
  const t = await getTranslations("admin.databaseHosts.errors");
  switch (result.error) {
    case "name_taken":
      return { status: "error", fieldErrors: { name: t(result.error) } };
    case "password_required":
      return { status: "error", fieldErrors: { password: t(result.error) } };
    case "unreachable":
    case "auth":
    case "permission":
    case "other":
      return {
        status: "error",
        message: result.detail ? `${t(result.error)} (${result.detail})` : t(result.error),
      };
    default:
      return { status: "error", message: t(result.error) };
  }
}

export async function saveDatabaseHostAction(_state: ActionState, formData: FormData): Promise<ActionState> {
  const actor = await requireAdminPermission("database-hosts.manage");
  const id = formString(formData, "id") || null;
  const parsed = await parseInput(formSchema, {
    name: formString(formData, "name"),
    host: formString(formData, "host"),
    port: formString(formData, "port"),
    username: formString(formData, "username"),
    password: formString(formData, "password"),
    maxDatabases: formString(formData, "maxDatabases"),
    nodeId: formString(formData, "nodeId"),
  });
  if (!parsed.ok) {
    return parsed.state;
  }
  const result = await saveDatabaseHost(actor, id, parsed.data);
  if (result.status !== "ok") {
    return errorState(result);
  }
  revalidatePath("/admin/database-hosts", "layout");
  if (!id) {
    redirect(`/admin/database-hosts/${result.data.id}?created=1` as Route);
  }
  const t = await getTranslations("admin.databaseHosts");
  return { status: "success", message: t("saved", { version: result.data.version }) };
}

export async function deleteDatabaseHostAction(
  _state: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const actor = await requireAdminPermission("database-hosts.manage");
  const result = await deleteDatabaseHost(actor, formString(formData, "id"));
  if (result.status !== "ok") {
    return errorState(result);
  }
  revalidatePath("/admin/database-hosts");
  redirect("/admin/database-hosts");
}
