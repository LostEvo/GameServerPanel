import "server-only";
import { cookies } from "next/headers";
import NextAuth, { type NextAuthConfig } from "next-auth";
import Discord, { type DiscordProfile } from "next-auth/providers/discord";
import { LOCALE_COOKIE } from "@/i18n/locale";
import { logActivity } from "../activity";
import { db } from "../db";
import { env, isDiscordConfigured, secureCookies } from "../env";
import { getRequestMeta } from "../request";
import { findUsableInvite } from "../services/invites";
import { getAllSettings } from "../settings";
import { createAdapter } from "./adapter";
import { INVITE_COOKIE, SESSION_MAX_AGE_SECONDS, sessionCookieName, sessionCookieOptions } from "./cookies";
import { getCurrentSession } from "./session";

export const DISCORD_PROVIDER = "discord";

/** Fehlercodes, die die Login-Seite übersetzt anzeigt (?error=…). */
export type DiscordLoginError =
  | "discord_disabled"
  | "discord_email_unverified"
  | "discord_email_taken"
  | "discord_in_use"
  | "discord_already_linked"
  | "registration_closed"
  | "registration_invite_required"
  | "suspended";

/**
 * Entscheidet, ob ein Discord-Login durchgeht: bekanntes Konto, Verknüpfung mit dem angemeldeten Nutzer
 * oder Registrierung (nur mit verifizierter E-Mail, passendem Registrierungsmodus und ohne bestehendes Konto).
 */
async function checkDiscordSignIn(
  providerAccountId: string,
  profile: DiscordProfile | undefined,
): Promise<true | string> {
  const settings = await getAllSettings();
  const current = await getCurrentSession();
  const linkingUser = current && !current.session.mfaPending ? current.user : null;
  const fail = (code: DiscordLoginError) =>
    linkingUser ? `/account/security?error=${code}` : `/login?error=${code}`;

  if (!settings.auth.discordLoginEnabled) {
    return fail("discord_disabled");
  }

  const existing = await db().account.findUnique({
    where: { provider_providerAccountId: { provider: DISCORD_PROVIDER, providerAccountId } },
    include: { user: { select: { id: true, suspended: true } } },
  });
  if (existing) {
    if (linkingUser && linkingUser.id !== existing.userId) {
      return fail("discord_in_use");
    }
    return existing.user.suspended ? fail("suspended") : true;
  }

  if (linkingUser) {
    const alreadyLinked = await db().account.count({
      where: { userId: linkingUser.id, provider: DISCORD_PROVIDER },
    });
    return alreadyLinked > 0 ? fail("discord_already_linked") : true;
  }

  const email = profile?.email?.toLowerCase();
  if (!email || profile?.verified !== true) {
    return fail("discord_email_unverified");
  }
  if (await db().user.findUnique({ where: { email }, select: { id: true } })) {
    return fail("discord_email_taken");
  }
  switch (settings.auth.registrationMode) {
    case "open":
      return true;
    case "invite": {
      const cookieStore = await cookies();
      const invite = await findUsableInvite(cookieStore.get(INVITE_COOKIE)?.value, email);
      return invite ? true : fail("registration_invite_required");
    }
    case "closed":
      return fail("registration_closed");
  }
}

function buildConfig(): NextAuthConfig {
  const config = env();
  return {
    adapter: createAdapter(),
    secret: config.AUTH_SECRET,
    trustHost: true,
    basePath: "/api/auth",
    useSecureCookies: secureCookies(),
    session: { strategy: "database", maxAge: SESSION_MAX_AGE_SECONDS },
    cookies: {
      sessionToken: { name: sessionCookieName(), options: sessionCookieOptions() },
    },
    pages: { signIn: "/login", error: "/login" },
    providers: isDiscordConfigured()
      ? [
          Discord({
            clientId: config.DISCORD_CLIENT_ID,
            clientSecret: config.DISCORD_CLIENT_SECRET,
            authorization: { params: { scope: "identify email", prompt: "none" } },
          }),
        ]
      : [],
    callbacks: {
      async signIn({ account, profile }) {
        if (account?.provider !== DISCORD_PROVIDER) {
          return false;
        }
        return checkDiscordSignIn(account.providerAccountId, profile as DiscordProfile | undefined);
      },
    },
    events: {
      async signIn({ user, isNewUser }) {
        if (!user.id) {
          return;
        }
        const meta = await getRequestMeta();
        const updated = await db().user.update({
          where: { id: user.id },
          data: { lastLoginAt: new Date() },
          select: { locale: true },
        });
        const cookieStore = await cookies();
        cookieStore.set(LOCALE_COOKIE, updated.locale, {
          path: "/",
          maxAge: 60 * 60 * 24 * 365,
          sameSite: "lax",
        });
        await logActivity({
          event: isNewUser ? "auth:register" : "auth:login.discord",
          actorId: user.id,
          ip: meta.ip,
          properties: { method: "discord" },
        });
      },
      async linkAccount({ user, account, profile }) {
        const discordProfile = profile as Partial<DiscordProfile> | undefined;
        const username = discordProfile?.username ?? null;
        await db().account.updateMany({
          where: { provider: account.provider, providerAccountId: account.providerAccountId },
          data: { providerUsername: username },
        });
        const meta = await getRequestMeta();
        await logActivity({
          event: "account:discord.linked",
          actorId: user.id ?? null,
          ip: meta.ip,
          properties: { discordUsername: username ?? "" },
        });
      },
    },
  };
}

export const { handlers, signIn: authSignIn } = NextAuth(() => buildConfig());
