import "server-only";
import { cookies } from "next/headers";
import QRCode from "qrcode";
import type { Locale } from "@gsp/shared";
import { decryptSecret, encryptSecret, generateTotpSecret, totpUri, verifyTotp } from "@gsp/shared/server";
import { hashPassword, verifyPassword } from "@gsp/shared/password";
import { setLocaleCookie } from "@/i18n/cookie";
import { logActivity } from "../activity";
import { replaceRecoveryCodes } from "../auth/recovery-codes";
import { revokeUserSessions, type CurrentSession } from "../auth/session";
import { issueUserToken } from "../auth/user-tokens";
import { DISCORD_PROVIDER } from "../auth/nextauth";
import { db } from "../db";
import { env, secureCookies } from "../env";
import { isMailEnabled, trySendMail } from "../mail/mailer";
import { buildMail } from "../mail/templates";
import { getRequestMeta } from "../request";
import { getAllSettings } from "../settings";

const TOTP_SETUP_COOKIE = "gsp_totp_setup";
const TOTP_SETUP_TTL_SECONDS = 15 * 60;

async function confirmPassword(current: CurrentSession, password: string): Promise<boolean> {
  if (!current.user.passwordHash) {
    return false;
  }
  return (await verifyPassword(current.user.passwordHash, password)).valid;
}

export async function updateProfile(
  current: CurrentSession,
  input: { displayName: string | null; username: string; locale: Locale },
): Promise<"ok" | "username_taken"> {
  if (input.username !== current.user.username) {
    const taken = await db().user.findUnique({ where: { username: input.username }, select: { id: true } });
    if (taken) {
      return "username_taken";
    }
  }
  await db().user.update({
    where: { id: current.user.id },
    data: { displayName: input.displayName, username: input.username, locale: input.locale },
  });
  await setLocaleCookie(input.locale);
  const meta = await getRequestMeta();
  await logActivity({ event: "account:profile.updated", actorId: current.user.id, ip: meta.ip });
  return "ok";
}

/**
 * Ändert das Passwort. Nutzer, die sich bisher nur per Discord anmelden, können ohne altes Passwort eines setzen.
 * Alle anderen Sessions werden beendet.
 */
export async function changePassword(
  current: CurrentSession,
  input: { currentPassword: string; newPassword: string },
): Promise<"ok" | "wrong_password"> {
  if (current.user.passwordHash && !(await confirmPassword(current, input.currentPassword))) {
    return "wrong_password";
  }
  await db().user.update({
    where: { id: current.user.id },
    data: { passwordHash: await hashPassword(input.newPassword), passwordChangedAt: new Date() },
  });
  await revokeUserSessions(current.user.id, current.session.id);
  const meta = await getRequestMeta();
  await logActivity({ event: "account:password.changed", actorId: current.user.id, ip: meta.ip });
  return "ok";
}

/**
 * Wechselt die E-Mail-Adresse. Mit Mailversand wird ein Bestätigungslink an die neue Adresse geschickt,
 * sonst wird sie direkt übernommen.
 */
export async function changeEmail(
  current: CurrentSession,
  input: { email: string; password: string },
): Promise<"changed" | "confirmation_sent" | "wrong_password" | "taken" | "unchanged"> {
  if (input.email === current.user.email) {
    return "unchanged";
  }
  if (current.user.passwordHash && !(await confirmPassword(current, input.password))) {
    return "wrong_password";
  }
  if (await db().user.findUnique({ where: { email: input.email }, select: { id: true } })) {
    return "taken";
  }
  const settings = await getAllSettings();
  const meta = await getRequestMeta();
  if (isMailEnabled(settings.mail)) {
    const token = await issueUserToken(current.user.id, "EMAIL_CHANGE", { email: input.email });
    const mail = await buildMail("emailChange", {
      to: input.email,
      locale: current.user.locale === "en" ? "en" : "de",
      panelName: settings.general.panelName,
      username: current.user.username,
      url: `${env().APP_URL}/verify-email/confirm?token=${encodeURIComponent(token)}`,
    });
    await trySendMail(mail);
    return "confirmation_sent";
  }
  await db().user.update({
    where: { id: current.user.id },
    data: { email: input.email, emailVerifiedAt: new Date() },
  });
  await logActivity({
    event: "account:email.changed",
    actorId: current.user.id,
    ip: meta.ip,
    properties: { from: current.user.email, to: input.email },
  });
  return "changed";
}

export interface TotpSetup {
  secret: string;
  uri: string;
  qrSvg: string;
}

/** Startet die 2FA-Einrichtung: Das neue Geheimnis liegt verschlüsselt in einem kurzlebigen Cookie, bis es bestätigt ist. */
export async function beginTotpSetup(current: CurrentSession): Promise<TotpSetup> {
  const secret = generateTotpSecret();
  const settings = await getAllSettings();
  const cookieStore = await cookies();
  cookieStore.set(TOTP_SETUP_COOKIE, encryptSecret(`${current.user.id}:${secret}`, env().APP_KEY), {
    httpOnly: true,
    sameSite: "strict",
    secure: secureCookies(),
    path: "/account",
    maxAge: TOTP_SETUP_TTL_SECONDS,
  });
  const uri = totpUri(secret, current.user.email, settings.general.panelName);
  const qrSvg = await QRCode.toString(uri, {
    type: "svg",
    margin: 1,
    errorCorrectionLevel: "M",
    color: { dark: "#0c0d10", light: "#ffffff" },
  });
  return { secret, uri, qrSvg };
}

/** Schließt die Einrichtung mit einem gültigen Code ab; Rückgabe: Recovery-Codes (nur dieses eine Mal sichtbar). */
export async function confirmTotpSetup(
  current: CurrentSession,
  code: string,
): Promise<{ status: "ok"; recoveryCodes: string[] } | { status: "invalid" | "expired" }> {
  const cookieStore = await cookies();
  const stored = cookieStore.get(TOTP_SETUP_COOKIE)?.value;
  if (!stored) {
    return { status: "expired" };
  }
  let secret: string;
  try {
    const [userId, value] = decryptSecret(stored, env().APP_KEY).split(":");
    if (userId !== current.user.id || !value) {
      return { status: "expired" };
    }
    secret = value;
  } catch {
    return { status: "expired" };
  }
  const step = verifyTotp(secret, code);
  if (step === null) {
    return { status: "invalid" };
  }
  await db().user.update({
    where: { id: current.user.id },
    data: {
      totpSecret: encryptSecret(secret, env().APP_KEY),
      totpEnabledAt: new Date(),
      totpLastUsedStep: step,
    },
  });
  cookieStore.delete({ name: TOTP_SETUP_COOKIE, path: "/account" });
  const recoveryCodes = await replaceRecoveryCodes(current.user.id);
  const meta = await getRequestMeta();
  await logActivity({ event: "account:2fa.enabled", actorId: current.user.id, ip: meta.ip });
  return { status: "ok", recoveryCodes };
}

/** Prüft einen aktuellen TOTP-Code des Nutzers (für Aktionen, die den zweiten Faktor verlangen). */
async function checkCurrentTotp(current: CurrentSession, code: string): Promise<boolean> {
  if (!current.user.totpSecret) {
    return false;
  }
  const step = verifyTotp(decryptSecret(current.user.totpSecret, env().APP_KEY), code, {
    lastUsedStep: current.user.totpLastUsedStep,
  });
  if (step === null) {
    return false;
  }
  await db().user.update({ where: { id: current.user.id }, data: { totpLastUsedStep: step } });
  return true;
}

export async function disableTotp(
  current: CurrentSession,
  code: string,
): Promise<"ok" | "invalid_code" | "required"> {
  const settings = await getAllSettings();
  if (settings.auth.enforceAdminTwoFactor && current.isAdmin) {
    return "required";
  }
  if (!(await checkCurrentTotp(current, code))) {
    return "invalid_code";
  }
  await db().$transaction([
    db().user.update({
      where: { id: current.user.id },
      data: { totpSecret: null, totpEnabledAt: null, totpLastUsedStep: null },
    }),
    db().recoveryCode.deleteMany({ where: { userId: current.user.id } }),
  ]);
  const meta = await getRequestMeta();
  await logActivity({ event: "account:2fa.disabled", actorId: current.user.id, ip: meta.ip });
  return "ok";
}

export async function regenerateRecoveryCodes(
  current: CurrentSession,
  code: string,
): Promise<{ status: "ok"; recoveryCodes: string[] } | { status: "invalid_code" }> {
  if (!(await checkCurrentTotp(current, code))) {
    return { status: "invalid_code" };
  }
  const recoveryCodes = await replaceRecoveryCodes(current.user.id);
  const meta = await getRequestMeta();
  await logActivity({ event: "account:2fa.recovery.regenerated", actorId: current.user.id, ip: meta.ip });
  return { status: "ok", recoveryCodes };
}

/** Trennt Discord; nur möglich, wenn danach noch ein Passwort zum Anmelden bleibt. */
export async function unlinkDiscord(current: CurrentSession): Promise<"ok" | "no_password" | "not_linked"> {
  const account = await db().account.findFirst({
    where: { userId: current.user.id, provider: DISCORD_PROVIDER },
  });
  if (!account) {
    return "not_linked";
  }
  if (!current.user.passwordHash) {
    return "no_password";
  }
  await db().account.delete({ where: { id: account.id } });
  const meta = await getRequestMeta();
  await logActivity({ event: "account:discord.unlinked", actorId: current.user.id, ip: meta.ip });
  return "ok";
}

export async function listSessions(userId: string) {
  return db().session.findMany({
    where: { userId, expiresAt: { gt: new Date() } },
    orderBy: { lastActiveAt: "desc" },
    select: { id: true, ip: true, userAgent: true, createdAt: true, lastActiveAt: true, mfaPending: true },
  });
}

export async function revokeSession(current: CurrentSession, sessionId: string): Promise<boolean> {
  const result = await db().session.deleteMany({ where: { id: sessionId, userId: current.user.id } });
  if (result.count > 0) {
    const meta = await getRequestMeta();
    await logActivity({
      event: "account:sessions.revoked",
      actorId: current.user.id,
      ip: meta.ip,
      properties: { count: 1 },
    });
  }
  return result.count > 0;
}

export async function revokeOtherSessions(current: CurrentSession): Promise<number> {
  const count = await revokeUserSessions(current.user.id, current.session.id);
  const meta = await getRequestMeta();
  await logActivity({
    event: "account:sessions.revoked",
    actorId: current.user.id,
    ip: meta.ip,
    properties: { count },
  });
  return count;
}
