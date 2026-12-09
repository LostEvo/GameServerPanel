import { NextResponse, type NextRequest } from "next/server";
import { buildContentSecurityPolicy, createNonce, HSTS_VALUE } from "@/lib/csp";

const PATHNAME_HEADER = "x-gsp-pathname";
const SESSION_COOKIES = ["gsp_session", "__Host-gsp_session"];

/** Seiten ohne Anmeldung. Alles andere braucht mindestens ein Session-Cookie (die echte Prüfung erfolgt serverseitig). */
const PUBLIC_PREFIXES = [
  "/login",
  "/register",
  "/forgot-password",
  "/reset-password",
  "/verify-email",
  "/setup",
  "/api/auth",
  "/api/health",
];

function isPublic(pathname: string): boolean {
  return PUBLIC_PREFIXES.some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`));
}

/**
 * Optimistische Vorprüfung: Ohne Session-Cookie direkt zum Login, und der aktuelle Pfad wird für die
 * serverseitigen Guards (Rücksprung nach dem Login) als Header durchgereicht.
 */
export function proxy(request: NextRequest) {
  const { pathname, search } = request.nextUrl;
  const hasSession = SESSION_COOKIES.some((name) => request.cookies.has(name));

  const https = (process.env.APP_URL ?? "").startsWith("https://");

  if (!isPublic(pathname) && !hasSession && !pathname.startsWith("/api/")) {
    const url = request.nextUrl.clone();
    url.pathname = "/login";
    url.search = pathname === "/" ? "" : `?next=${encodeURIComponent(pathname + search)}`;
    return withTransportSecurity(NextResponse.redirect(url), https);
  }

  // Next liest den Nonce aus dem CSP-Header der Anfrage und setzt ihn an seine Skript-Tags.
  const csp = buildContentSecurityPolicy({
    nonce: createNonce(),
    development: process.env.NODE_ENV === "development",
    https,
  });
  const headers = new Headers(request.headers);
  headers.set(PATHNAME_HEADER, pathname + search);
  headers.set("Content-Security-Policy", csp);
  const response = NextResponse.next({ request: { headers } });
  response.headers.set("Content-Security-Policy", csp);
  return withTransportSecurity(response, https);
}

function withTransportSecurity(response: NextResponse, https: boolean): NextResponse {
  if (https) {
    response.headers.set("Strict-Transport-Security", HSTS_VALUE);
  }
  return response;
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico|woff2?)$).*)"],
};
