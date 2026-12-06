import { NextResponse, type NextRequest } from "next/server";

const PATHNAME_HEADER = "x-gsp-pathname";
const SESSION_COOKIES = ["gsp_session", "__Host-gsp_session"];

/** Seiten ohne Anmeldung. Alles andere braucht mindestens ein Session-Cookie (die echte Prüfung erfolgt serverseitig). */
const PUBLIC_PREFIXES = [
  "/login",
  "/register",
  "/forgot-password",
  "/reset-password",
  "/verify-email",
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

  if (!isPublic(pathname) && !hasSession && !pathname.startsWith("/api/")) {
    const url = request.nextUrl.clone();
    url.pathname = "/login";
    url.search = pathname === "/" ? "" : `?next=${encodeURIComponent(pathname + search)}`;
    return NextResponse.redirect(url);
  }

  const headers = new Headers(request.headers);
  headers.set(PATHNAME_HEADER, pathname + search);
  return NextResponse.next({ request: { headers } });
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico|woff2?)$).*)"],
};
