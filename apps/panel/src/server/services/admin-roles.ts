import "server-only";
import type { AdminPermission } from "@gsp/shared";
import { logActivity } from "../activity";
import type { CurrentSession } from "../auth/session";
import { db } from "../db";
import { getRequestMeta } from "../request";

export async function listRoles() {
  return db().adminRole.findMany({
    orderBy: { name: "asc" },
    include: { _count: { select: { users: true } } },
  });
}

export async function getRole(id: string) {
  return db().adminRole.findUnique({ where: { id }, include: { _count: { select: { users: true } } } });
}

export async function saveRole(
  actor: CurrentSession,
  input: { id: string | null; name: string; description: string | null; permissions: AdminPermission[] },
): Promise<
  { status: "ok"; id: string } | { status: "error"; error: "name_taken" | "not_found" | "escalation" }
> {
  // Ohne Root-Rechte: nur Rechte vergeben, die man selbst hat, und die eigene Rolle nicht ändern.
  if (
    !actor.user.rootAdmin &&
    (input.id === actor.user.adminRoleId ||
      input.permissions.some((permission) => !actor.adminPermissions.includes(permission)))
  ) {
    return { status: "error", error: "escalation" };
  }
  const clash = await db().adminRole.findUnique({ where: { name: input.name }, select: { id: true } });
  if (clash && clash.id !== input.id) {
    return { status: "error", error: "name_taken" };
  }
  const meta = await getRequestMeta();
  if (input.id) {
    const exists = await db().adminRole.count({ where: { id: input.id } });
    if (exists === 0) {
      return { status: "error", error: "not_found" };
    }
    await db().adminRole.update({
      where: { id: input.id },
      data: { name: input.name, description: input.description, permissions: input.permissions },
    });
    await logActivity({
      event: "admin:role.updated",
      actorId: actor.user.id,
      ip: meta.ip,
      properties: { roleId: input.id, name: input.name, permissions: input.permissions },
    });
    return { status: "ok", id: input.id };
  }
  const role = await db().adminRole.create({
    data: { name: input.name, description: input.description, permissions: input.permissions },
  });
  await logActivity({
    event: "admin:role.created",
    actorId: actor.user.id,
    ip: meta.ip,
    properties: { roleId: role.id, name: role.name, permissions: input.permissions },
  });
  return { status: "ok", id: role.id };
}

/** Löscht eine Rolle; Nutzer mit dieser Rolle verlieren ihre Admin-Rechte (Fremdschlüssel SET NULL). */
export async function deleteRole(actor: CurrentSession, id: string): Promise<boolean> {
  if (!actor.user.rootAdmin && actor.user.adminRoleId === id) {
    return false;
  }
  const role = await db().adminRole.findUnique({ where: { id } });
  if (!role) {
    return false;
  }
  await db().adminRole.delete({ where: { id } });
  const meta = await getRequestMeta();
  await logActivity({
    event: "admin:role.deleted",
    actorId: actor.user.id,
    ip: meta.ip,
    properties: { roleId: id, name: role.name },
  });
  return true;
}
