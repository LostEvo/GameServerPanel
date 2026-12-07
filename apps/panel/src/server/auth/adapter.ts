import "server-only";
import { cookies } from "next/headers";
import type { Adapter, AdapterAccount, AdapterSession, AdapterUser } from "next-auth/adapters";
import type { User } from "@gsp/db";
import { hashToken } from "@gsp/shared/server";
import { LOCALE_COOKIE, isLocale } from "@/i18n/locale";
import { db } from "../db";
import { getRequestMeta } from "../request";
import { findUsableInvite, markInviteUsed } from "../services/invites";
import { getSettings } from "../settings";
import { INVITE_COOKIE } from "./cookies";
import { generateUniqueUsername } from "./username";

function toAdapterUser(user: User): AdapterUser {
  return {
    id: user.id,
    email: user.email,
    emailVerified: user.emailVerifiedAt,
    name: user.displayName ?? user.username,
    image: user.image,
  };
}

/**
 * Auth.js-Adapter für Discord-Logins. Sessions landen in derselben Tabelle wie E-Mail/Passwort-Logins
 * (nur Token-Hash gespeichert). Sessions mit offenem zweitem Faktor zählen für Auth.js als nicht angemeldet,
 * damit sie keine Konten verknüpfen können. OAuth-Tokens werden bewusst nicht gespeichert.
 */
export function createAdapter(): Adapter {
  return {
    async createUser(user) {
      const cookieStore = await cookies();
      const localeCookie = cookieStore.get(LOCALE_COOKIE)?.value;
      const general = await getSettings("general");
      const created = await db().user.create({
        data: {
          email: user.email.toLowerCase(),
          // Discord liefert nur verifizierte Adressen (geprüft im signIn-Callback).
          emailVerifiedAt: new Date(),
          username: await generateUniqueUsername(user.name ?? user.email.split("@")[0] ?? "user"),
          displayName: user.name?.slice(0, 64) ?? null,
          image: user.image?.slice(0, 512) ?? null,
          locale: isLocale(localeCookie) ? localeCookie : general.defaultLocale,
        },
      });
      const invite = await findUsableInvite(cookieStore.get(INVITE_COOKIE)?.value, created.email);
      if (invite) {
        await markInviteUsed(invite.id, created.id);
        cookieStore.delete(INVITE_COOKIE);
      }
      return toAdapterUser(created);
    },

    async getUser(id) {
      const user = await db().user.findUnique({ where: { id } });
      return user ? toAdapterUser(user) : null;
    },

    async getUserByEmail(email) {
      const user = await db().user.findUnique({ where: { email: email.toLowerCase() } });
      return user ? toAdapterUser(user) : null;
    },

    async getUserByAccount({ provider, providerAccountId }) {
      const account = await db().account.findUnique({
        where: { provider_providerAccountId: { provider, providerAccountId } },
        include: { user: true },
      });
      return account ? toAdapterUser(account.user) : null;
    },

    async updateUser(user) {
      const updated = await db().user.update({
        where: { id: user.id },
        data: {
          ...(user.image !== undefined ? { image: user.image?.slice(0, 512) ?? null } : {}),
          ...(user.emailVerified !== undefined ? { emailVerifiedAt: user.emailVerified } : {}),
        },
      });
      return toAdapterUser(updated);
    },

    async linkAccount(account: AdapterAccount) {
      await db().account.create({
        data: {
          userId: account.userId,
          type: account.type,
          provider: account.provider,
          providerAccountId: account.providerAccountId,
          scope: typeof account.scope === "string" ? account.scope.slice(0, 512) : null,
        },
      });
    },

    async unlinkAccount({ provider, providerAccountId }) {
      await db().account.deleteMany({ where: { provider, providerAccountId } });
    },

    async createSession({ sessionToken, userId, expires }) {
      const user = await db().user.findUniqueOrThrow({
        where: { id: userId },
        select: { totpEnabledAt: true },
      });
      const meta = await getRequestMeta();
      await db().session.create({
        data: {
          tokenHash: hashToken(sessionToken),
          userId,
          expiresAt: expires,
          ip: meta.ip,
          userAgent: meta.userAgent,
          mfaPending: user.totpEnabledAt !== null,
        },
      });
      return { sessionToken, userId, expires };
    },

    async getSessionAndUser(sessionToken) {
      const session = await db().session.findUnique({
        where: { tokenHash: hashToken(sessionToken) },
        include: { user: true },
      });
      if (
        !session ||
        session.mfaPending ||
        session.user.suspended ||
        session.expiresAt.getTime() <= Date.now()
      ) {
        return null;
      }
      const adapterSession: AdapterSession = {
        sessionToken,
        userId: session.userId,
        expires: session.expiresAt,
      };
      return { session: adapterSession, user: toAdapterUser(session.user) };
    },

    async updateSession({ sessionToken, expires }) {
      const tokenHash = hashToken(sessionToken);
      const session = await db().session.findUnique({ where: { tokenHash } });
      if (!session) {
        return null;
      }
      const updated = expires
        ? await db().session.update({ where: { tokenHash }, data: { expiresAt: expires } })
        : session;
      return { sessionToken, userId: updated.userId, expires: updated.expiresAt };
    },

    async deleteSession(sessionToken) {
      await db().session.deleteMany({ where: { tokenHash: hashToken(sessionToken) } });
    },
  };
}
