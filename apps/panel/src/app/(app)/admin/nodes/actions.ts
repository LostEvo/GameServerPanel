"use server";

import type { Route } from "next";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { z } from "zod";
import { fqdnSchema, ipAddressSchema, parsePortList } from "@gsp/shared";
import { formBoolean, formString, formStrings, type ActionState } from "@/lib/action-state";
import { requireAdminPermission } from "@/server/auth/guards";
import { createAllocations, deleteAllocations, updateAllocation } from "@/server/services/allocations";
import { createNodeInstallCommand } from "@/server/services/node-install";
import { createNode, deleteNode, resetNodeToken, updateNode, type NodeError } from "@/server/services/nodes";
import { parseInput } from "@/server/validation";

/** Obergrenze für Arbeitsspeicher und Disk einer Node: 16 TiB in MiB. */
const MAX_MIB = 16 * 1024 * 1024;

const nodeSchema = z
  .object({
    name: z.string().trim().min(1).max(64),
    description: z
      .string()
      .trim()
      .max(255)
      .transform((value) => (value.length > 0 ? value : null)),
    locationId: z.string().min(1).max(32),
    public: z.boolean(),
    fqdn: fqdnSchema,
    scheme: z.enum(["http", "https"]),
    behindProxy: z.boolean(),
    daemonPort: z.coerce.number().int().min(1).max(65_535),
    sftpPort: z.coerce.number().int().min(1).max(65_535),
    memory: z.coerce.number().int().min(1).max(MAX_MIB),
    memoryOverallocate: z.coerce.number().int().min(-100).max(1000),
    disk: z.coerce.number().int().min(1).max(MAX_MIB),
    diskOverallocate: z.coerce.number().int().min(-100).max(1000),
    uploadSizeMb: z.coerce.number().int().min(1).max(102_400),
    maintenance: z.boolean(),
  })
  .refine((value) => value.daemonPort !== value.sftpPort, {
    path: ["sftpPort"],
    error: "validation.portsDistinct",
  });

function readNodeForm(formData: FormData) {
  return {
    name: formString(formData, "name"),
    description: formString(formData, "description"),
    locationId: formString(formData, "locationId"),
    public: formBoolean(formData, "public"),
    fqdn: formString(formData, "fqdn"),
    scheme: formString(formData, "scheme"),
    behindProxy: formBoolean(formData, "behindProxy"),
    daemonPort: formString(formData, "daemonPort"),
    sftpPort: formString(formData, "sftpPort"),
    memory: formString(formData, "memory"),
    memoryOverallocate: formString(formData, "memoryOverallocate"),
    disk: formString(formData, "disk"),
    diskOverallocate: formString(formData, "diskOverallocate"),
    uploadSizeMb: formString(formData, "uploadSizeMb"),
    maintenance: formBoolean(formData, "maintenance"),
  };
}

async function nodeErrorState(error: NodeError): Promise<ActionState<never>> {
  const t = await getTranslations("admin.nodes.errors");
  if (error === "name_taken") {
    return { status: "error", fieldErrors: { name: t(error) } };
  }
  if (error === "location_not_found") {
    return { status: "error", fieldErrors: { locationId: t(error) } };
  }
  return { status: "error", message: t(error) };
}

export async function createNodeAction(_state: ActionState, formData: FormData): Promise<ActionState> {
  const actor = await requireAdminPermission("nodes.manage");
  const parsed = await parseInput(nodeSchema, readNodeForm(formData));
  if (!parsed.ok) {
    return parsed.state;
  }
  const result = await createNode(actor, parsed.data);
  if (result.status === "error") {
    return nodeErrorState(result.error);
  }
  revalidatePath("/admin/nodes");
  redirect(`/admin/nodes/${result.id}/configuration?created=1` as Route);
}

export async function updateNodeAction(_state: ActionState, formData: FormData): Promise<ActionState> {
  const actor = await requireAdminPermission("nodes.manage");
  const id = formString(formData, "id");
  const parsed = await parseInput(nodeSchema, readNodeForm(formData));
  if (!parsed.ok) {
    return parsed.state;
  }
  const result = await updateNode(actor, id, parsed.data);
  if (result.status === "error") {
    return nodeErrorState(result.error);
  }
  revalidatePath("/admin/nodes", "layout");
  const t = await getTranslations("admin.nodes");
  return { status: "success", message: t("saved") };
}

export async function deleteNodeAction(_state: ActionState, formData: FormData): Promise<ActionState> {
  const actor = await requireAdminPermission("nodes.manage");
  const result = await deleteNode(actor, formString(formData, "id"));
  if (result.status === "error") {
    return nodeErrorState(result.error);
  }
  revalidatePath("/admin/nodes");
  redirect("/admin/nodes");
}

export async function resetNodeTokenAction(_state: ActionState, formData: FormData): Promise<ActionState> {
  const actor = await requireAdminPermission("nodes.manage");
  const t = await getTranslations("admin.nodes");
  const id = formString(formData, "id");
  if (!(await resetNodeToken(actor, id))) {
    return { status: "error", message: t("errors.not_found") };
  }
  revalidatePath(`/admin/nodes/${id}`, "layout");
  return { status: "success", message: t("tokenReset") };
}

export async function createNodeInstallCommandAction(
  _state: ActionState<{ command: string; expiresAt: string }>,
  formData: FormData,
): Promise<ActionState<{ command: string; expiresAt: string }>> {
  const actor = await requireAdminPermission("nodes.manage");
  const t = await getTranslations("admin.nodes");
  const result = await createNodeInstallCommand(actor, formString(formData, "id"));
  if (!result) {
    return { status: "error", message: t("errors.not_found") };
  }
  return { status: "success", data: { command: result.command, expiresAt: result.expiresAt.toISOString() } };
}

const allocationSchema = z.object({
  ip: ipAddressSchema,
  ports: z.string().max(2000),
  ipAlias: z
    .string()
    .trim()
    .max(191)
    .transform((value) => (value.length > 0 ? value : null)),
  notes: z
    .string()
    .trim()
    .max(255)
    .transform((value) => (value.length > 0 ? value : null)),
});

export async function createAllocationsAction(_state: ActionState, formData: FormData): Promise<ActionState> {
  const actor = await requireAdminPermission("nodes.manage");
  const t = await getTranslations("admin.allocations");
  const nodeId = formString(formData, "nodeId");
  const parsed = await parseInput(allocationSchema, {
    ip: formString(formData, "ip"),
    ports: formString(formData, "ports"),
    ipAlias: formString(formData, "ipAlias"),
    notes: formString(formData, "notes"),
  });
  if (!parsed.ok) {
    return parsed.state;
  }
  const ports = parsePortList(parsed.data.ports);
  if (!ports.ok) {
    return {
      status: "error",
      fieldErrors: { ports: t(`errors.${ports.error}`, { detail: ports.detail ?? "–" }) },
    };
  }
  const result = await createAllocations(actor, nodeId, { ...parsed.data, ports: ports.ports });
  if (result.status === "error") {
    return { status: "error", message: t("errors.not_found") };
  }
  revalidatePath(`/admin/nodes/${nodeId}`, "layout");
  return {
    status: "success",
    message: t("created", { created: result.created, skipped: result.skipped }),
  };
}

export async function deleteAllocationsAction(_state: ActionState, formData: FormData): Promise<ActionState> {
  const actor = await requireAdminPermission("nodes.manage");
  const t = await getTranslations("admin.allocations");
  const nodeId = formString(formData, "nodeId");
  const ids = formStrings(formData, "allocationIds").slice(0, 1000);
  if (ids.length === 0) {
    return { status: "error", message: t("errors.none_selected") };
  }
  const result = await deleteAllocations(actor, nodeId, ids);
  revalidatePath(`/admin/nodes/${nodeId}`, "layout");
  return { status: "success", message: t("deleted", { deleted: result.deleted, skipped: result.skipped }) };
}

export async function updateAllocationAction(_state: ActionState, formData: FormData): Promise<ActionState> {
  const actor = await requireAdminPermission("nodes.manage");
  const t = await getTranslations("admin.allocations");
  const nodeId = formString(formData, "nodeId");
  const parsed = await parseInput(allocationSchema.pick({ ipAlias: true, notes: true }), {
    ipAlias: formString(formData, "ipAlias"),
    notes: formString(formData, "notes"),
  });
  if (!parsed.ok) {
    return parsed.state;
  }
  const updated = await updateAllocation(actor, nodeId, formString(formData, "allocationId"), parsed.data);
  if (!updated) {
    return { status: "error", message: t("errors.not_found") };
  }
  revalidatePath(`/admin/nodes/${nodeId}/allocations`);
  return { status: "success", message: t("updated") };
}
