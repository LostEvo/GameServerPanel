import "server-only";
import { forbidden, redirect } from "next/navigation";
import { headers } from "next/headers";
import { hasPermission, type AdminPermission } from "@gsp/shared";
import { isMailEnabled } from "../mail/mailer";
import { getAllSettings } from "../settings";
import { getCurrentSession, type CurrentSession } from "./session";

export const PATHNAME_HEADER = "x-gsp-pathname";

/** Nur relative, panel-interne Ziele sind als Rücksprung erlaubt (kein Open Redirect). */
export function safeRedirectTarget(value: string | null | undefined, fallback = "/"): string {
  if (!value || !value.startsWith("/") || value.startsWith("//") || value.startsWith("/\\")) {
    return fallback;
  }
  return value;
}

async function currentPath(): Promise<string> {
  const headerStore = await headers();
  return safeRedirectTarget(headerStore.get(PATHNAME_HEADER), "/");
}

function loginUrl(next: string): string {
  return next === "/" ? "/login" : `/login?next=${encodeURIComponent(next)}`;
}

export interface RequireUserOptions {
  /** Für die Seite, auf der Admins 2FA einrichten, wenn es erzwungen wird. */
  allowMissingTwoFactor?: boolean;
  /** Für die Seite, auf der die E-Mail-Bestätigung erneut angefordert wird. */
  allowUnverifiedEmail?: boolean;
}

/**
 * Verlangt einen vollständig angemeldeten Nutzer.
 * Leitet um auf Login, 2FA-Abfrage, E-Mail-Bestätigung oder (für Admins bei erzwungener 2FA) auf die Einrichtung.
 */
export async function requireUser(options: RequireUserOptions = {}): Promise<CurrentSession> {
  const current = await getCurrentSession();
  if (!current) {
    redirect(loginUrl(await currentPath()));
  }
  if (current.session.mfaPending) {
    redirect("/login/two-factor");
  }
  const settings = await getAllSettings();
  if (
    !options.allowUnverifiedEmail &&
    settings.auth.requireEmailVerification &&
    isMailEnabled(settings.mail) &&
    current.user.emailVerifiedAt === null
  ) {
    redirect("/verify-email");
  }
  if (
    !options.allowMissingTwoFactor &&
    settings.auth.enforceAdminTwoFactor &&
    current.isAdmin &&
    current.user.totpEnabledAt === null
  ) {
    redirect("/account/security?required=2fa");
  }
  return current;
}

export function hasAdminPermission(current: CurrentSession, permission: AdminPermission): boolean {
  return hasPermission(current.adminPermissions, permission);
}

/** Verlangt ein Admin-Recht; ohne Recht antwortet die Seite mit 403. */
export async function requireAdminPermission(permission: AdminPermission): Promise<CurrentSession> {
  const current = await requireUser();
  if (!hasAdminPermission(current, permission)) {
    forbidden();
  }
  return current;
}

/** Für Login- und Registrierungsseiten: Angemeldete Nutzer werden weitergeleitet. */
export async function redirectIfAuthenticated(next?: string | null): Promise<void> {
  const current = await getCurrentSession();
  if (current && !current.session.mfaPending) {
    redirect(safeRedirectTarget(next, "/"));
  }
}
