import "server-only";
import { cookies } from "next/headers";
import type { User } from "@gsp/db";
import { decryptSecret, safeEqual, verifyTotp } from "@gsp/shared/server";
import { hashPassword, verifyPassword } from "@gsp/shared/password";
import { setLocaleCookie } from "@/i18n/cookie";
import { LOCALE_COOKIE, isLocale } from "@/i18n/locale";
import { logActivity } from "../activity";
import { consumeRecoveryCode } from "../auth/recovery-codes";
import { completeMfa, createUserSession, getCurrentSession, revokeUserSessions } from "../auth/session";
import { consumeUserToken, issueUserToken } from "../auth/user-tokens";
import { db } from "../db";
import { env } from "../env";
import { isMailEnabled, trySendMail } from "../mail/mailer";
import { buildMail } from "../mail/templates";
import { rateLimit, resetRateLimit } from "../rate-limit";
import { getRequestMeta } from "../request";
import { getAllSettings } from "../settings";
import { findUsableInvite, markInviteUsed } from "./invites";

const LOGIN_WINDOW_SECONDS = 15 * 60;

let dummyHash: Promise<string> | undefined;

/** Gleiche Rechenzeit auch für unbekannte Nutzer, damit sich Konten nicht über die Antwortzeit erraten lassen. */
async function burnPasswordCheck(password: string): Promise<void> {
  dummyHash ??= hashPassword("timing-equalizer-password");
  await verifyPassword(await dummyHash, password);
}

export type LoginResult =
  | { status: "ok" }
  | { status: "two_factor" }
  | { status: "invalid" }
  | { status: "suspended" }
  | { status: "rate_limited"; retryAfterSeconds: number };

export async function loginWithPassword(identifierInput: string, password: string): Promise<LoginResult> {
  const identifier = identifierInput.trim().toLowerCase();
  const meta = await getRequestMeta();
  const [byIp, byIdentifier] = await Promise.all([
    rateLimit(`login:ip:${meta.ip ?? "unknown"}`, 30, LOGIN_WINDOW_SECONDS),
    rateLimit(`login:id:${identifier}`, 8, LOGIN_WINDOW_SECONDS),
  ]);
  if (!byIp.allowed || !byIdentifier.allowed) {
    return {
      status: "rate_limited",
      retryAfterSeconds: Math.max(byIp.allowed ? 0 : byIp.retryAfterSeconds, byIdentifier.retryAfterSeconds),
    };
  }

  const user = await db().user.findFirst({
    where: identifier.includes("@") ? { email: identifier } : { username: identifier },
  });
  if (!user?.passwordHash) {
    await burnPasswordCheck(password);
    return { status: "invalid" };
  }

  const check = await verifyPassword(user.passwordHash, password);
  if (!check.valid) {
    await logActivity({
      event: "auth:login.failed",
      actorId: user.id,
      ip: meta.ip,
      properties: { method: "password" },
    });
    return { status: "invalid" };
  }
  if (user.suspended) {
    return { status: "suspended" };
  }
  if (check.needsRehash) {
    await db().user.update({ where: { id: user.id }, data: { passwordHash: await hashPassword(password) } });
  }

  await createUserSession(user);
  await db().user.update({ where: { id: user.id }, data: { lastLoginAt: new Date() } });
  await resetRateLimit(`login:id:${identifier}`);
  await setLocaleCookie(isLocale(user.locale) ? user.locale : "de");
  await logActivity({
    event: "auth:login.success",
    actorId: user.id,
    ip: meta.ip,
    properties: { method: "password" },
  });
  return user.totpEnabledAt ? { status: "two_factor" } : { status: "ok" };
}

export type TwoFactorResult = "ok" | "invalid" | "no_session" | "rate_limited";

/** Bestätigt den zweiten Faktor der aktuellen Session mit TOTP-Code oder Recovery-Code. */
export async function verifyTwoFactorLogin(input: string): Promise<TwoFactorResult> {
  const current = await getCurrentSession();
  if (!current?.session.mfaPending || !current.user.totpSecret) {
    return "no_session";
  }
  const limit = await rateLimit(`2fa:${current.user.id}`, 10, LOGIN_WINDOW_SECONDS);
  if (!limit.allowed) {
    return "rate_limited";
  }
  const meta = await getRequestMeta();
  const code = input.replace(/\s/g, "");

  if (/^\d{6}$/.test(code)) {
    const secret = decryptSecret(current.user.totpSecret, env().APP_KEY);
    const step = verifyTotp(secret, code, { lastUsedStep: current.user.totpLastUsedStep });
    if (step !== null) {
      await db().user.update({ where: { id: current.user.id }, data: { totpLastUsedStep: step } });
      await completeMfa(current.session.id);
      await resetRateLimit(`2fa:${current.user.id}`);
      return "ok";
    }
  } else if (await consumeRecoveryCode(current.user.id, code)) {
    await completeMfa(current.session.id);
    await resetRateLimit(`2fa:${current.user.id}`);
    await logActivity({ event: "account:2fa.recovery.used", actorId: current.user.id, ip: meta.ip });
    return "ok";
  }

  await logActivity({ event: "auth:2fa.challenge.failed", actorId: current.user.id, ip: meta.ip });
  return "invalid";
}

export type RegistrationDenial = "closed" | "invite_required" | "invite_invalid" | "setup_code";

export type RegistrationAccess =
  | { allowed: true; firstUser: boolean; inviteId: string | null; inviteEmail: string | null }
  | { allowed: false; reason: RegistrationDenial };

/** Gibt es noch keinen Root-Admin? Dann führt /setup durch die Einrichtung. */
export async function needsSetup(): Promise<boolean> {
  return (await db().user.count({ where: { rootAdmin: true } })) === 0;
}

/** Stimmt der Einrichtungscode (SETUP_TOKEN)? Ohne gesetzten Code ist jede Eingabe recht. */
export function setupCodeValid(code: string | null): boolean {
  const expected = env().SETUP_TOKEN;
  if (!expected) {
    return true;
  }
  return safeEqual((code ?? "").trim().toLowerCase(), expected.toLowerCase());
}

/**
 * Darf sich jemand registrieren? Solange es keinen Root-Admin gibt, wird der erste Nutzer Root-Admin –
 * mit gesetztem SETUP_TOKEN nur mit dem Einrichtungscode.
 */
export async function checkRegistrationAccess(
  inviteCode: string | null,
  setupCode: string | null = null,
): Promise<RegistrationAccess> {
  if (await needsSetup()) {
    return setupCodeValid(setupCode)
      ? { allowed: true, firstUser: true, inviteId: null, inviteEmail: null }
      : { allowed: false, reason: "setup_code" };
  }
  const settings = await getAllSettings();
  if (inviteCode) {
    const invite = await findUsableInvite(inviteCode);
    if (!invite) {
      return { allowed: false, reason: "invite_invalid" };
    }
    return { allowed: true, firstUser: false, inviteId: invite.id, inviteEmail: invite.email };
  }
  if (settings.auth.registrationMode === "open") {
    return { allowed: true, firstUser: false, inviteId: null, inviteEmail: null };
  }
  return {
    allowed: false,
    reason: settings.auth.registrationMode === "invite" ? "invite_required" : "closed",
  };
}

export type RegisterResult =
  | { status: "ok"; verificationSent: boolean }
  | { status: "denied"; reason: RegistrationDenial | "invite_email_mismatch" }
  | { status: "taken"; field: "email" | "username" }
  | { status: "rate_limited" };

export async function registerWithPassword(input: {
  username: string;
  email: string;
  password: string;
  inviteCode: string | null;
  setupCode?: string | null;
}): Promise<RegisterResult> {
  const meta = await getRequestMeta();
  const limit = await rateLimit(`register:ip:${meta.ip ?? "unknown"}`, 5, 60 * 60);
  if (!limit.allowed) {
    return { status: "rate_limited" };
  }
  const access = await checkRegistrationAccess(input.inviteCode, input.setupCode ?? null);
  if (!access.allowed) {
    return { status: "denied", reason: access.reason };
  }
  if (access.inviteEmail && access.inviteEmail !== input.email) {
    return { status: "denied", reason: "invite_email_mismatch" };
  }
  if (await db().user.findUnique({ where: { email: input.email }, select: { id: true } })) {
    return { status: "taken", field: "email" };
  }
  if (await db().user.findUnique({ where: { username: input.username }, select: { id: true } })) {
    return { status: "taken", field: "username" };
  }

  const settings = await getAllSettings();
  const cookieStore = await cookies();
  const localeCookie = cookieStore.get(LOCALE_COOKIE)?.value;
  const mailEnabled = isMailEnabled(settings.mail);

  const user = await db().user.create({
    data: {
      email: input.email,
      username: input.username,
      passwordHash: await hashPassword(input.password),
      passwordChangedAt: new Date(),
      locale: isLocale(localeCookie) ? localeCookie : settings.general.defaultLocale,
      rootAdmin: access.firstUser,
      // Ohne Mailversand lässt sich nichts bestätigen; der erste Admin gilt immer als bestätigt.
      emailVerifiedAt: access.firstUser || !mailEnabled ? new Date() : null,
    },
  });
  if (access.inviteId) {
    await markInviteUsed(access.inviteId, user.id);
  }
  await logActivity({
    event: "auth:register",
    actorId: user.id,
    ip: meta.ip,
    properties: { method: "password", firstUser: access.firstUser, invited: access.inviteId !== null },
  });

  const verificationSent = user.emailVerifiedAt === null ? await sendVerificationMail(user) : false;
  await createUserSession(user);
  await db().user.update({ where: { id: user.id }, data: { lastLoginAt: new Date() } });
  return { status: "ok", verificationSent };
}

/** Schickt einen Bestätigungslink an die (neue) E-Mail-Adresse. */
export async function sendVerificationMail(
  user: Pick<User, "id" | "email" | "locale" | "username">,
): Promise<boolean> {
  const settings = await getAllSettings();
  if (!isMailEnabled(settings.mail)) {
    return false;
  }
  const token = await issueUserToken(user.id, "EMAIL_VERIFY");
  const mail = await buildMail("verifyEmail", {
    to: user.email,
    locale: isLocale(user.locale) ? user.locale : settings.general.defaultLocale,
    panelName: settings.general.panelName,
    username: user.username,
    url: `${env().APP_URL}/verify-email/confirm?token=${encodeURIComponent(token)}`,
  });
  return trySendMail(mail);
}

/** Bestätigt eine E-Mail-Adresse (Registrierung) oder übernimmt eine neue Adresse (Wechsel). */
export async function confirmEmailToken(
  token: string,
): Promise<"verified" | "changed" | "taken" | "invalid"> {
  const verify = await consumeUserToken("EMAIL_VERIFY", token);
  if (verify) {
    await db().user.update({ where: { id: verify.userId }, data: { emailVerifiedAt: new Date() } });
    await logActivity({ event: "auth:email.verified", actorId: verify.userId });
    return "verified";
  }
  const change = await consumeUserToken("EMAIL_CHANGE", token);
  if (!change) {
    return "invalid";
  }
  const payload = change.payload as { email?: unknown } | null;
  const email = typeof payload?.email === "string" ? payload.email : null;
  if (!email) {
    return "invalid";
  }
  if (await db().user.findUnique({ where: { email }, select: { id: true } })) {
    return "taken";
  }
  const previous = await db().user.findUniqueOrThrow({
    where: { id: change.userId },
    select: { email: true },
  });
  await db().user.update({ where: { id: change.userId }, data: { email, emailVerifiedAt: new Date() } });
  await logActivity({
    event: "account:email.changed",
    actorId: change.userId,
    properties: { from: previous.email, to: email },
  });
  return "changed";
}

/** Fordert einen Reset-Link an. Antwortet absichtlich immer gleich, egal ob es das Konto gibt. */
export async function requestPasswordReset(
  emailInput: string,
): Promise<"sent" | "rate_limited" | "mail_disabled"> {
  const settings = await getAllSettings();
  if (!isMailEnabled(settings.mail)) {
    return "mail_disabled";
  }
  const email = emailInput.trim().toLowerCase();
  const meta = await getRequestMeta();
  const [byIp, byEmail] = await Promise.all([
    rateLimit(`reset:ip:${meta.ip ?? "unknown"}`, 10, 60 * 60),
    rateLimit(`reset:email:${email}`, 3, 60 * 60),
  ]);
  if (!byIp.allowed || !byEmail.allowed) {
    return "rate_limited";
  }
  const user = await db().user.findUnique({ where: { email } });
  if (user && !user.suspended) {
    const token = await issueUserToken(user.id, "PASSWORD_RESET");
    const mail = await buildMail("passwordReset", {
      to: user.email,
      locale: isLocale(user.locale) ? user.locale : settings.general.defaultLocale,
      panelName: settings.general.panelName,
      username: user.username,
      url: passwordResetUrl(token),
    });
    await trySendMail(mail);
    await logActivity({
      event: "auth:password.reset.requested",
      actorId: user.id,
      ip: meta.ip,
      properties: { via: "mail" },
    });
  }
  return "sent";
}

export function passwordResetUrl(token: string): string {
  return `${env().APP_URL}/reset-password?token=${encodeURIComponent(token)}`;
}

/** Setzt ein neues Passwort über einen Reset-Link und beendet alle Sessions des Nutzers. */
export async function resetPasswordWithToken(token: string, password: string): Promise<"ok" | "invalid"> {
  const row = await consumeUserToken("PASSWORD_RESET", token);
  if (!row) {
    return "invalid";
  }
  await db().user.update({
    where: { id: row.userId },
    data: { passwordHash: await hashPassword(password), passwordChangedAt: new Date() },
  });
  await revokeUserSessions(row.userId);
  const meta = await getRequestMeta();
  await logActivity({ event: "auth:password.reset", actorId: row.userId, ip: meta.ip });
  return "ok";
}
