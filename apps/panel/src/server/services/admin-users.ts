import "server-only";
import type { Prisma } from "@gsp/db";
import { hashPassword } from "@gsp/shared/password";
import { logActivity } from "../activity";
import { revokeUserSessions, type CurrentSession } from "../auth/session";
import { issueUserToken } from "../auth/user-tokens";
import { db } from "../db";
import { getRequestMeta } from "../request";
import { passwordResetUrl } from "./auth";

export const USERS_PAGE_SIZE = 25;
/** Einrichtungs- bzw. Reset-Links, die ein Admin erzeugt, gelten länger als per Mail angeforderte. */
const ADMIN_LINK_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export type UserFilter = "all" | "admins" | "suspended" | "two_factor";

export async function listUsers(input: { query: string; page: number; filter: UserFilter }) {
  const query = input.query.trim();
  // AND, damit sich Suche und Filter "Admins" (beide mit OR) nicht gegenseitig überschreiben
  const conditions: Prisma.UserWhereInput[] = [];
  if (query) {
    conditions.push({
      OR: [
        { email: { contains: query } },
        { username: { contains: query.toLowerCase() } },
        { displayName: { contains: query } },
      ],
    });
  }
  if (input.filter === "admins") {
    conditions.push({ OR: [{ rootAdmin: true }, { adminRoleId: { not: null } }] });
  } else if (input.filter === "suspended") {
    conditions.push({ suspended: true });
  } else if (input.filter === "two_factor") {
    conditions.push({ totpEnabledAt: { not: null } });
  }
  const where: Prisma.UserWhereInput = { AND: conditions };
  const [total, items] = await Promise.all([
    db().user.count({ where }),
    db().user.findMany({
      where,
      orderBy: { createdAt: "desc" },
      skip: (input.page - 1) * USERS_PAGE_SIZE,
      take: USERS_PAGE_SIZE,
      include: {
        adminRole: { select: { id: true, name: true } },
        _count: { select: { servers: true } },
        accounts: { select: { provider: true } },
      },
    }),
  ]);
  return { total, items, pageCount: Math.max(1, Math.ceil(total / USERS_PAGE_SIZE)) };
}

export async function getUserDetail(id: string) {
  return db().user.findUnique({
    where: { id },
    include: {
      adminRole: true,
      accounts: { select: { id: true, provider: true, providerUsername: true, createdAt: true } },
      _count: { select: { servers: true, subuserOf: true, apiKeys: true } },
      sessions: {
        where: { expiresAt: { gt: new Date() } },
        orderBy: { lastActiveAt: "desc" },
        select: { id: true, ip: true, userAgent: true, lastActiveAt: true, createdAt: true },
      },
      activities: { orderBy: { createdAt: "desc" }, take: 15 },
    },
  });
}

export type AdminUserError =
  | "email_taken"
  | "username_taken"
  | "not_found"
  | "root_required"
  | "self_protection"
  | "last_root_admin"
  | "has_servers"
  | "role_not_found";

/** Nicht-Root-Admins dürfen keine Admins (Root oder mit Rolle) bearbeiten und keine Admin-Rechte vergeben. */
function canManageTarget(
  actor: CurrentSession,
  target: { rootAdmin: boolean; adminRoleId: string | null },
): boolean {
  return actor.user.rootAdmin || (!target.rootAdmin && target.adminRoleId === null);
}

async function assertRoleExists(adminRoleId: string | null): Promise<boolean> {
  return adminRoleId === null || (await db().adminRole.count({ where: { id: adminRoleId } })) === 1;
}

export async function createUserByAdmin(
  actor: CurrentSession,
  input: {
    email: string;
    username: string;
    displayName: string | null;
    password: string | null;
    rootAdmin: boolean;
    adminRoleId: string | null;
  },
): Promise<
  { status: "ok"; userId: string; setupUrl: string | null } | { status: "error"; error: AdminUserError }
> {
  if ((input.rootAdmin || input.adminRoleId) && !actor.user.rootAdmin) {
    return { status: "error", error: "root_required" };
  }
  if (!(await assertRoleExists(input.adminRoleId))) {
    return { status: "error", error: "role_not_found" };
  }
  if (await db().user.findUnique({ where: { email: input.email }, select: { id: true } })) {
    return { status: "error", error: "email_taken" };
  }
  if (await db().user.findUnique({ where: { username: input.username }, select: { id: true } })) {
    return { status: "error", error: "username_taken" };
  }
  const user = await db().user.create({
    data: {
      email: input.email,
      username: input.username,
      displayName: input.displayName,
      passwordHash: input.password ? await hashPassword(input.password) : null,
      passwordChangedAt: input.password ? new Date() : null,
      emailVerifiedAt: new Date(),
      rootAdmin: input.rootAdmin,
      adminRoleId: input.adminRoleId,
    },
  });
  const setupUrl = input.password
    ? null
    : passwordResetUrl(
        await issueUserToken(user.id, "PASSWORD_RESET", { purpose: "setup" }, ADMIN_LINK_TTL_MS),
      );
  const meta = await getRequestMeta();
  await logActivity({
    event: "admin:user.created",
    actorId: actor.user.id,
    ip: meta.ip,
    properties: { userId: user.id, username: user.username, rootAdmin: input.rootAdmin },
  });
  return { status: "ok", userId: user.id, setupUrl };
}

export async function updateUserByAdmin(
  actor: CurrentSession,
  userId: string,
  input: {
    email: string;
    username: string;
    displayName: string | null;
    suspended: boolean;
    rootAdmin: boolean;
    adminRoleId: string | null;
    emailVerified: boolean;
  },
): Promise<{ status: "ok" } | { status: "error"; error: AdminUserError }> {
  const target = await db().user.findUnique({ where: { id: userId } });
  if (!target) {
    return { status: "error", error: "not_found" };
  }
  if (!canManageTarget(actor, target)) {
    return { status: "error", error: "root_required" };
  }
  const adminChanged = target.rootAdmin !== input.rootAdmin || target.adminRoleId !== input.adminRoleId;
  if (adminChanged && !actor.user.rootAdmin) {
    return { status: "error", error: "root_required" };
  }
  const isSelf = target.id === actor.user.id;
  if (isSelf && (input.suspended || (target.rootAdmin && !input.rootAdmin))) {
    return { status: "error", error: "self_protection" };
  }
  if (target.rootAdmin && (!input.rootAdmin || input.suspended)) {
    const roots = await db().user.count({ where: { rootAdmin: true, suspended: false } });
    if (roots <= 1) {
      return { status: "error", error: "last_root_admin" };
    }
  }
  if (!(await assertRoleExists(input.adminRoleId))) {
    return { status: "error", error: "role_not_found" };
  }
  if (
    input.email !== target.email &&
    (await db().user.findUnique({ where: { email: input.email }, select: { id: true } }))
  ) {
    return { status: "error", error: "email_taken" };
  }
  if (
    input.username !== target.username &&
    (await db().user.findUnique({ where: { username: input.username }, select: { id: true } }))
  ) {
    return { status: "error", error: "username_taken" };
  }

  await db().user.update({
    where: { id: userId },
    data: {
      email: input.email,
      username: input.username,
      displayName: input.displayName,
      suspended: input.suspended,
      rootAdmin: input.rootAdmin,
      adminRoleId: input.adminRoleId,
      emailVerifiedAt: input.emailVerified ? (target.emailVerifiedAt ?? new Date()) : null,
    },
  });
  if (input.suspended && !target.suspended) {
    await revokeUserSessions(userId);
  }
  const meta = await getRequestMeta();
  await logActivity({
    event: "admin:user.updated",
    actorId: actor.user.id,
    ip: meta.ip,
    properties: {
      userId,
      suspended: input.suspended,
      rootAdmin: input.rootAdmin,
      adminRoleId: input.adminRoleId ?? "",
    },
  });
  return { status: "ok" };
}

export async function deleteUserByAdmin(
  actor: CurrentSession,
  userId: string,
): Promise<{ status: "ok" } | { status: "error"; error: AdminUserError }> {
  const target = await db().user.findUnique({
    where: { id: userId },
    include: { _count: { select: { servers: true } } },
  });
  if (!target) {
    return { status: "error", error: "not_found" };
  }
  if (target.id === actor.user.id) {
    return { status: "error", error: "self_protection" };
  }
  if (!canManageTarget(actor, target)) {
    return { status: "error", error: "root_required" };
  }
  if (target._count.servers > 0) {
    return { status: "error", error: "has_servers" };
  }
  if (target.rootAdmin && (await db().user.count({ where: { rootAdmin: true } })) <= 1) {
    return { status: "error", error: "last_root_admin" };
  }
  await db().user.delete({ where: { id: userId } });
  const meta = await getRequestMeta();
  await logActivity({
    event: "admin:user.deleted",
    actorId: actor.user.id,
    ip: meta.ip,
    properties: { userId, username: target.username, email: target.email },
  });
  return { status: "ok" };
}

type SimpleResult = { status: "ok" } | { status: "error"; error: AdminUserError };

async function loadManageable(
  actor: CurrentSession,
  userId: string,
): Promise<{ ok: true } | { ok: false; error: "not_found" | "root_required" }> {
  const target = await db().user.findUnique({ where: { id: userId } });
  if (!target) {
    return { ok: false, error: "not_found" };
  }
  if (target.id !== actor.user.id && !canManageTarget(actor, target)) {
    return { ok: false, error: "root_required" };
  }
  return { ok: true };
}

export async function resetUserTwoFactor(actor: CurrentSession, userId: string): Promise<SimpleResult> {
  const loaded = await loadManageable(actor, userId);
  if (!loaded.ok) {
    return { status: "error", error: loaded.error };
  }
  await db().$transaction([
    db().user.update({
      where: { id: userId },
      data: { totpSecret: null, totpEnabledAt: null, totpLastUsedStep: null },
    }),
    db().recoveryCode.deleteMany({ where: { userId } }),
    db().session.deleteMany({ where: { userId } }),
  ]);
  const meta = await getRequestMeta();
  await logActivity({
    event: "admin:user.2fa.reset",
    actorId: actor.user.id,
    ip: meta.ip,
    properties: { userId },
  });
  return { status: "ok" };
}

export async function revokeSessionsByAdmin(actor: CurrentSession, userId: string): Promise<SimpleResult> {
  const loaded = await loadManageable(actor, userId);
  if (!loaded.ok) {
    return { status: "error", error: loaded.error };
  }
  const count = await revokeUserSessions(userId, userId === actor.user.id ? actor.session.id : undefined);
  const meta = await getRequestMeta();
  await logActivity({
    event: "admin:user.sessions.revoked",
    actorId: actor.user.id,
    ip: meta.ip,
    properties: { userId, count },
  });
  return { status: "ok" };
}

/** Einmal-Link zum Setzen eines neuen Passworts, den ein Admin weitergibt (funktioniert ohne Mailversand). */
export async function createResetLinkByAdmin(
  actor: CurrentSession,
  userId: string,
): Promise<{ status: "ok"; url: string } | { status: "error"; error: AdminUserError }> {
  const loaded = await loadManageable(actor, userId);
  if (!loaded.ok) {
    return { status: "error", error: loaded.error };
  }
  const url = passwordResetUrl(
    await issueUserToken(userId, "PASSWORD_RESET", { purpose: "admin" }, ADMIN_LINK_TTL_MS),
  );
  const meta = await getRequestMeta();
  await logActivity({
    event: "admin:user.reset-link",
    actorId: actor.user.id,
    ip: meta.ip,
    properties: { userId },
  });
  return { status: "ok", url };
}
