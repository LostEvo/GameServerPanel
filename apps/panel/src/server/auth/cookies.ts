import "server-only";
import { secureCookies } from "../env";

export const SESSION_MAX_AGE_SECONDS = 30 * 24 * 60 * 60;
export const INVITE_COOKIE = "gsp_invite";

/** Mit HTTPS gilt das strengere Präfix __Host- (nur Secure, nur Pfad /, keine Domain). */
export function sessionCookieName(): string {
  return secureCookies() ? "__Host-gsp_session" : "gsp_session";
}

export function sessionCookieOptions() {
  return {
    httpOnly: true,
    sameSite: "lax" as const,
    path: "/",
    secure: secureCookies(),
  };
}
