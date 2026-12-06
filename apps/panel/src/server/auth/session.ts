import "server-only";
import { cache } from "react";
import { cookies } from "next/headers";
import type { AdminRole, Session, User } from "@gsp/db";
import type { AdminPermission } from "@gsp/shared";
import { generateToken, hashToken } from "@gsp/shared/server";
import { db } from "../db";
import { getRequestMeta } from "../request";
import { SESSION_MAX_AGE_SECONDS, sessionCookieName, sessionCookieOptions } from "./cookies";
import { resolveAdminPermissions } from "./permissions";

export type SessionUser = User & { adminRole: AdminRole | null };

export interface CurrentSession {
  session: Session;
  user: SessionUser;
  adminPermissions: AdminPermission[];
  isAdmin: boolean;
}

/** lastActiveAt wird höchstens alle 5 Minuten geschrieben. */
const ACTIVITY_WRITE_INTERVAL_MS = 5 * 60 * 1000;

/**
 * Legt eine Session an und setzt das Cookie. Nur in Server Actions und Route Handlers aufrufen.
 * Gespeichert wird nur der Hash des Tokens.
 */
export async function createUserSession(user: Pick<User, "id" | "totpEnabledAt">): Promise<void> {
  const token = generateToken(32);
  const meta = await getRequestMeta();
  const expiresAt = new Date(Date.now() + SESSION_MAX_AGE_SECONDS * 1000);
  await db().session.create({
    data: {
      tokenHash: hashToken(token),
      userId: user.id,
      expiresAt,
      ip: meta.ip,
      userAgent: meta.userAgent,
      mfaPending: user.totpEnabledAt !== null,
    },
  });
  const cookieStore = await cookies();
  cookieStore.set(sessionCookieName(), token, { ...sessionCookieOptions(), expires: expiresAt });
}

async function readSessionToken(): Promise<string | null> {
  const cookieStore = await cookies();
  return cookieStore.get(sessionCookieName())?.value ?? null;
}

/**
 * Session der aktuellen Anfrage inklusive Nutzer und Admin-Rechten, oder null.
 * Abgelaufene Sessions und gesperrte Nutzer gelten als nicht angemeldet.
 * Sessions mit offenem zweitem Faktor werden zurückgegeben (mfaPending), die Guards leiten sie um.
 */
export const getCurrentSession = cache(async (): Promise<CurrentSession | null> => {
  const token = await readSessionToken();
  if (!token) {
    return null;
  }
  const session = await db().session.findUnique({
    where: { tokenHash: hashToken(token) },
    include: { user: { include: { adminRole: true } } },
  });
  if (!session || session.expiresAt.getTime() <= Date.now() || session.user.suspended) {
    return null;
  }
  if (Date.now() - session.lastActiveAt.getTime() > ACTIVITY_WRITE_INTERVAL_MS) {
    await db()
      .session.update({ where: { id: session.id }, data: { lastActiveAt: new Date() } })
      .catch((error: unknown) => {
        console.error("lastActiveAt konnte nicht aktualisiert werden", error);
      });
  }
  const { user, ...sessionRow } = session;
  const adminPermissions = resolveAdminPermissions(user);
  return { session: sessionRow, user, adminPermissions, isAdmin: adminPermissions.length > 0 };
});

/** Beendet die aktuelle Session und löscht das Cookie. */
export async function destroyCurrentSession(): Promise<void> {
  const token = await readSessionToken();
  if (token) {
    await db().session.deleteMany({ where: { tokenHash: hashToken(token) } });
  }
  const cookieStore = await cookies();
  cookieStore.delete({ name: sessionCookieName(), path: "/" });
}

/** Markiert den zweiten Faktor der Session als bestätigt. */
export async function completeMfa(sessionId: string): Promise<void> {
  await db().session.update({
    where: { id: sessionId },
    data: { mfaPending: false, lastActiveAt: new Date() },
  });
}

/** Beendet alle Sessions eines Nutzers, optional außer einer. */
export async function revokeUserSessions(userId: string, exceptSessionId?: string): Promise<number> {
  const result = await db().session.deleteMany({
    where: { userId, ...(exceptSessionId ? { id: { not: exceptSessionId } } : {}) },
  });
  return result.count;
}
