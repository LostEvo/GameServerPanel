import "server-only";
import type { Invite } from "@gsp/db";
import { generateToken, hashToken } from "@gsp/shared/server";
import { db } from "../db";
import { env } from "../env";

export const INVITE_DEFAULT_DAYS = 7;

export function inviteUrl(code: string): string {
  return `${env().APP_URL}/register?invite=${encodeURIComponent(code)}`;
}

/** Gültige, unbenutzte Einladung zum Code. Ist die Einladung an eine E-Mail gebunden, muss diese passen. */
export async function findUsableInvite(
  code: string | null | undefined,
  email?: string,
): Promise<Invite | null> {
  if (!code || code.length > 128) {
    return null;
  }
  const invite = await db().invite.findUnique({ where: { codeHash: hashToken(code) } });
  if (!invite || invite.usedAt !== null || invite.expiresAt.getTime() <= Date.now()) {
    return null;
  }
  if (invite.email && email !== undefined && invite.email !== email.toLowerCase()) {
    return null;
  }
  return invite;
}

/** Markiert eine Einladung atomar als benutzt; false, wenn sie inzwischen verbraucht war. */
export async function markInviteUsed(inviteId: string, userId: string): Promise<boolean> {
  const result = await db().invite.updateMany({
    where: { id: inviteId, usedAt: null },
    data: { usedAt: new Date(), usedById: userId },
  });
  return result.count === 1;
}

export async function createInvite(input: {
  createdById: string;
  email: string | null;
  validDays: number;
}): Promise<{ invite: Invite; code: string }> {
  const code = generateToken(24);
  const invite = await db().invite.create({
    data: {
      codeHash: hashToken(code),
      email: input.email,
      createdById: input.createdById,
      expiresAt: new Date(Date.now() + input.validDays * 24 * 60 * 60 * 1000),
    },
  });
  return { invite, code };
}

export type InviteState = "open" | "used" | "expired";

export function inviteState(invite: Pick<Invite, "usedAt" | "expiresAt">, now: number): InviteState {
  if (invite.usedAt) {
    return "used";
  }
  return invite.expiresAt.getTime() <= now ? "expired" : "open";
}

export async function listInvites() {
  const invites = await db().invite.findMany({
    orderBy: { createdAt: "desc" },
    take: 100,
    include: {
      createdBy: { select: { id: true, username: true } },
      usedBy: { select: { id: true, username: true } },
    },
  });
  const now = Date.now();
  return invites.map((invite) => ({
    ...invite,
    state: inviteState(invite, now),
  }));
}

/** Entfernt eine noch nicht benutzte Einladung. Benutzte bleiben zur Nachvollziehbarkeit erhalten. */
export async function revokeInvite(inviteId: string): Promise<boolean> {
  const result = await db().invite.deleteMany({ where: { id: inviteId, usedAt: null } });
  return result.count === 1;
}
