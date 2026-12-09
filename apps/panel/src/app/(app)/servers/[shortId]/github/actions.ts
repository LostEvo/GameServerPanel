"use server";

import type { Route } from "next";
import { revalidatePath } from "next/cache";
import { getTranslations } from "next-intl/server";
import { gitRepoInputSchema, type ServerPermission } from "@gsp/shared";
import { formBoolean, formString, type ActionState } from "@/lib/action-state";
import { canServer, requireServerAccess, type ServerAccess } from "@/server/auth/server-access";
import { savedState } from "@/server/server-messages";
import { createGitRepo, deleteGitRepo, updateGitRepo, type GitRepoResult } from "@/server/services/git-repos";
import { parseInput } from "@/server/validation";

async function access(formData: FormData, permission: ServerPermission): Promise<ServerAccess | null> {
  const result = await requireServerAccess(formString(formData, "shortId"));
  return canServer(result, permission) ? result : null;
}

async function result(
  current: ServerAccess,
  outcome: GitRepoResult,
  message: "created" | "updated" | "deleted",
) {
  revalidatePath(`/servers/${current.server.shortId}/github` as Route);
  const t = await getTranslations("servers.github");
  if (outcome.status === "error") {
    return { status: "error", message: t(`errors.${outcome.error}`) } as const;
  }
  return savedState(t(message), outcome.daemon);
}

async function forbidden(): Promise<ActionState> {
  const t = await getTranslations("servers.github.errors");
  return { status: "error", message: t("forbidden") };
}

/** Legt ein Repository an oder ändert es (id gesetzt). */
export async function saveGitRepoAction(_state: ActionState, formData: FormData): Promise<ActionState> {
  const id = formString(formData, "id");
  const current = await access(formData, id ? "github.update" : "github.create");
  if (!current) {
    return forbidden();
  }
  const parsed = await parseInput(gitRepoInputSchema, {
    repository: formString(formData, "repository"),
    branch: formString(formData, "branch"),
    path: formString(formData, "path"),
    source: formString(formData, "source"),
    token: formString(formData, "token"),
    clean: formBoolean(formData, "clean"),
  });
  if (!parsed.ok) {
    return parsed.state;
  }
  if (id) {
    return result(
      current,
      await updateGitRepo(current, id, parsed.data, formBoolean(formData, "removeToken")),
      "updated",
    );
  }
  return result(current, await createGitRepo(current, parsed.data), "created");
}

export async function deleteGitRepoAction(_state: ActionState, formData: FormData): Promise<ActionState> {
  const current = await access(formData, "github.delete");
  if (!current) {
    return forbidden();
  }
  return result(current, await deleteGitRepo(current, formString(formData, "id")), "deleted");
}
