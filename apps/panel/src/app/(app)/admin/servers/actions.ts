"use server";

import type { Route } from "next";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { z } from "zod";
import { dockerImageSchema } from "@gsp/shared";
import { formBoolean, formString, formStrings, type ActionState } from "@/lib/action-state";
import { readVariableFields } from "@/lib/server-form";
import { requireAdminPermission } from "@/server/auth/guards";
import { db } from "@/server/db";
import {
  daemonFailureMessage,
  savedState,
  serverErrorMessage,
  variableFieldErrors,
} from "@/server/server-messages";
import {
  createServer,
  deleteServer,
  reinstallServer,
  setServerSuspended,
  updateServerBuild,
  updateServerDetails,
  updateServerStartup,
  type DaemonFailure,
  type ServerError,
} from "@/server/services/servers";
import { cancelTransfer, startTransfer, type TransferError } from "@/server/services/transfers";
import { parseInput } from "@/server/validation";

const MAX_MIB = 16 * 1024 * 1024;

const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .transform((value) => (value.length > 0 ? value : null));

const detailsSchema = z.object({
  name: z.string().trim().min(1).max(191),
  description: optionalText(2000),
  externalId: optionalText(191),
  owner: z.string().trim().min(1).max(191),
});

const limitsSchema = z.object({
  memory: z.coerce.number().int().min(0).max(MAX_MIB),
  swap: z.coerce.number().int().min(-1).max(MAX_MIB),
  disk: z.coerce.number().int().min(0).max(MAX_MIB),
  io: z.coerce.number().int().min(10).max(1000),
  cpu: z.coerce.number().int().min(0).max(100_000),
  threads: z
    .string()
    .trim()
    .max(64)
    .regex(/^(\d+(-\d+)?(,\d+(-\d+)?)*)?$/, { error: "validation.format" })
    .transform((value) => (value.length > 0 ? value : null)),
  oomKiller: z.boolean(),
  databaseLimit: z.coerce.number().int().min(0).max(1000),
  allocationLimit: z.coerce.number().int().min(0).max(1000),
  backupLimit: z.coerce.number().int().min(0).max(1000),
  crashRestartEnabled: z.boolean(),
  crashRestartMax: z.coerce.number().int().min(0).max(20),
});

const allocationsSchema = z.object({
  allocationId: z.string().min(1).max(32),
  additionalAllocationIds: z.array(z.string().min(1).max(32)).max(99),
});

const startupSchema = z.object({
  image: dockerImageSchema,
  startup: z.string().trim().min(1).max(4096),
});

const createSchema = detailsSchema
  .extend(limitsSchema.shape)
  .extend(allocationsSchema.shape)
  .extend(startupSchema.shape)
  .extend({ nodeId: z.string().min(1).max(32), eggId: z.string().min(1).max(32) });

function readLimits(formData: FormData) {
  return {
    memory: formString(formData, "memory"),
    swap: formString(formData, "swap"),
    disk: formString(formData, "disk"),
    io: formString(formData, "io"),
    cpu: formString(formData, "cpu"),
    threads: formString(formData, "threads"),
    oomKiller: formBoolean(formData, "oomKiller"),
    databaseLimit: formString(formData, "databaseLimit"),
    allocationLimit: formString(formData, "allocationLimit"),
    backupLimit: formString(formData, "backupLimit"),
    crashRestartEnabled: formBoolean(formData, "crashRestartEnabled"),
    crashRestartMax: formString(formData, "crashRestartMax"),
  };
}

function readAllocations(formData: FormData) {
  const allocationId = formString(formData, "allocationId");
  return {
    allocationId,
    additionalAllocationIds: formStrings(formData, "additionalAllocationIds").filter(
      (id) => id !== allocationId,
    ),
  };
}

/** Benutzername oder E-Mail → Nutzer-ID */
async function resolveOwner(owner: string): Promise<string | null> {
  const user = await db().user.findFirst({
    where: { OR: [{ username: owner }, { email: owner.toLowerCase() }] },
    select: { id: true },
  });
  return user?.id ?? null;
}

const FIELD_FOR_ERROR: Partial<Record<ServerError, string>> = {
  owner_not_found: "owner",
  allocation_unavailable: "allocationId",
  capacity_memory: "memory",
  capacity_disk: "disk",
  node_not_found: "nodeId",
  egg_not_found: "eggId",
};

async function errorState(error: ServerError, daemon?: DaemonFailure): Promise<ActionState> {
  const message = await serverErrorMessage(error, daemon);
  const field = FIELD_FOR_ERROR[error];
  return field
    ? { status: "error", message, fieldErrors: { [field]: message } }
    : { status: "error", message };
}

async function ownerMissing(): Promise<ActionState> {
  const t = await getTranslations("servers.errors");
  return { status: "error", fieldErrors: { owner: t("owner_not_found") } };
}

function revalidateServer(id: string) {
  revalidatePath("/admin/servers");
  revalidatePath(`/admin/servers/${id}` as Route, "layout");
}

export async function createServerAction(_state: ActionState, formData: FormData): Promise<ActionState> {
  const actor = await requireAdminPermission("servers.create");
  const parsed = await parseInput(createSchema, {
    name: formString(formData, "name"),
    description: formString(formData, "description"),
    externalId: formString(formData, "externalId"),
    owner: formString(formData, "owner"),
    nodeId: formString(formData, "nodeId"),
    eggId: formString(formData, "eggId"),
    image: formString(formData, "image"),
    startup: formString(formData, "startup"),
    ...readLimits(formData),
    ...readAllocations(formData),
  });
  if (!parsed.ok) {
    return parsed.state;
  }
  const { owner, ...input } = parsed.data;
  const ownerId = await resolveOwner(owner);
  if (!ownerId) {
    return ownerMissing();
  }
  if (input.externalId && (await db().server.count({ where: { externalId: input.externalId } })) > 0) {
    const t = await getTranslations("validation");
    return { status: "error", fieldErrors: { externalId: t("invalid") } };
  }
  const result = await createServer(actor, { ...input, ownerId, variables: readVariableFields(formData) });
  if (result.status === "invalid_variables") {
    return { status: "error", fieldErrors: await variableFieldErrors(result.violations) };
  }
  if (result.status === "error") {
    return errorState(result.error, result.daemon);
  }
  revalidatePath("/admin/servers");
  redirect(`/admin/servers/${result.data.id}?created=1` as Route);
}

export async function updateDetailsAction(_state: ActionState, formData: FormData): Promise<ActionState> {
  const actor = await requireAdminPermission("servers.manage");
  const id = formString(formData, "id");
  const parsed = await parseInput(detailsSchema, {
    name: formString(formData, "name"),
    description: formString(formData, "description"),
    externalId: formString(formData, "externalId"),
    owner: formString(formData, "owner"),
  });
  if (!parsed.ok) {
    return parsed.state;
  }
  const { owner, ...input } = parsed.data;
  const ownerId = await resolveOwner(owner);
  if (!ownerId) {
    return ownerMissing();
  }
  if (input.externalId) {
    const clash = await db().server.findFirst({
      where: { externalId: input.externalId },
      select: { id: true },
    });
    if (clash && clash.id !== id) {
      const t = await getTranslations("validation");
      return { status: "error", fieldErrors: { externalId: t("invalid") } };
    }
  }
  const result = await updateServerDetails(actor, id, { ...input, ownerId });
  if (result.status !== "ok") {
    return result.status === "error" ? errorState(result.error, result.daemon) : { status: "error" };
  }
  revalidateServer(id);
  const t = await getTranslations("admin.servers");
  return savedState(t("saved"), result.pending);
}

export async function updateBuildAction(_state: ActionState, formData: FormData): Promise<ActionState> {
  const actor = await requireAdminPermission("servers.manage");
  const id = formString(formData, "id");
  const parsed = await parseInput(limitsSchema.extend(allocationsSchema.shape), {
    ...readLimits(formData),
    ...readAllocations(formData),
  });
  if (!parsed.ok) {
    return parsed.state;
  }
  const { additionalAllocationIds, ...input } = parsed.data;
  const result = await updateServerBuild(actor, id, { ...input, allocationIds: additionalAllocationIds });
  if (result.status !== "ok") {
    return result.status === "error" ? errorState(result.error, result.daemon) : { status: "error" };
  }
  revalidateServer(id);
  const t = await getTranslations("admin.servers");
  return savedState(t("saved"), result.pending);
}

export async function updateStartupAction(_state: ActionState, formData: FormData): Promise<ActionState> {
  const actor = await requireAdminPermission("servers.manage");
  const id = formString(formData, "id");
  const parsed = await parseInput(startupSchema, {
    image: formString(formData, "image"),
    startup: formString(formData, "startup"),
  });
  if (!parsed.ok) {
    return parsed.state;
  }
  const result = await updateServerStartup(
    actor,
    id,
    { ...parsed.data, variables: readVariableFields(formData) },
    { editableOnly: false, event: "admin:server.updated" },
  );
  if (result.status === "invalid_variables") {
    return { status: "error", fieldErrors: await variableFieldErrors(result.violations) };
  }
  if (result.status === "error") {
    return errorState(result.error, result.daemon);
  }
  revalidateServer(id);
  const t = await getTranslations("admin.servers");
  return savedState(t("saved"), result.pending);
}

export async function reinstallServerAction(_state: ActionState, formData: FormData): Promise<ActionState> {
  const actor = await requireAdminPermission("servers.manage");
  const id = formString(formData, "id");
  const result = await reinstallServer(actor, id, "admin:server.reinstalled");
  if (result.status !== "ok") {
    return result.status === "error" ? errorState(result.error, result.daemon) : { status: "error" };
  }
  revalidateServer(id);
  const t = await getTranslations("admin.servers.manage");
  return { status: "success", message: t("reinstallStarted") };
}

export async function setSuspendedAction(_state: ActionState, formData: FormData): Promise<ActionState> {
  const actor = await requireAdminPermission("servers.manage");
  const id = formString(formData, "id");
  const suspended = formBoolean(formData, "suspended");
  const result = await setServerSuspended(actor, id, suspended);
  if (result.status !== "ok") {
    return result.status === "error" ? errorState(result.error, result.daemon) : { status: "error" };
  }
  revalidateServer(id);
  const t = await getTranslations("admin.servers.manage");
  return savedState(t(suspended ? "suspended" : "unsuspended"), result.pending);
}

export async function deleteServerAction(_state: ActionState, formData: FormData): Promise<ActionState> {
  const actor = await requireAdminPermission("servers.manage");
  const id = formString(formData, "id");
  const server = await db().server.findUnique({ where: { id }, select: { name: true } });
  if (!server) {
    return errorState("not_found");
  }
  if (formString(formData, "confirmName").trim() !== server.name) {
    const t = await getTranslations("admin.servers.manage");
    return { status: "error", message: t("deleteNameMismatch") };
  }
  const result = await deleteServer(actor, id, formBoolean(formData, "force"));
  if (result.status !== "ok") {
    return result.status === "error" ? errorState(result.error, result.daemon) : { status: "error" };
  }
  revalidatePath("/admin/servers");
  redirect("/admin/servers");
}

// ───────────────────────────── Transfer ─────────────────────────────

const transferSchema = allocationsSchema.extend({ nodeId: z.string().min(1).max(32) });

const TRANSFER_FIELD_FOR_ERROR: Partial<Record<TransferError, string>> = {
  node_not_found: "nodeId",
  same_node: "nodeId",
  capacity_memory: "nodeId",
  capacity_disk: "nodeId",
  allocation_unavailable: "allocationId",
};

async function transferErrorState(error: TransferError, daemon?: DaemonFailure): Promise<ActionState> {
  const t = await getTranslations("admin.servers.transfer.errors");
  const message = daemon
    ? t(error, { message: await daemonFailureMessage(daemon) })
    : t(error, { message: "" });
  const field = TRANSFER_FIELD_FOR_ERROR[error];
  return field
    ? { status: "error", message, fieldErrors: { [field]: message } }
    : { status: "error", message };
}

export async function startTransferAction(_state: ActionState, formData: FormData): Promise<ActionState> {
  const actor = await requireAdminPermission("servers.manage");
  const id = formString(formData, "id");
  const parsed = await parseInput(transferSchema, {
    nodeId: formString(formData, "nodeId"),
    ...readAllocations(formData),
  });
  if (!parsed.ok) {
    return parsed.state;
  }
  const result = await startTransfer(actor, id, {
    nodeId: parsed.data.nodeId,
    allocationId: parsed.data.allocationId,
    allocationIds: parsed.data.additionalAllocationIds,
  });
  if (result.status === "error") {
    return transferErrorState(result.error, result.daemon);
  }
  revalidateServer(id);
  const t = await getTranslations("admin.servers.transfer");
  return { status: "success", message: t("started") };
}

export async function cancelTransferAction(_state: ActionState, formData: FormData): Promise<ActionState> {
  const actor = await requireAdminPermission("servers.manage");
  const id = formString(formData, "id");
  const result = await cancelTransfer(actor, id);
  if (result.status === "error") {
    return transferErrorState(result.error, result.daemon);
  }
  revalidateServer(id);
  const t = await getTranslations("admin.servers.transfer");
  return { status: "success", message: t("cancelled") };
}
