import "server-only";
import { NextResponse, type NextRequest } from "next/server";
import { env } from "./env";

export const NO_STORE = { "Cache-Control": "no-store" } as const;

/** Nur Anfragen von der eigenen Oberfläche; schützt zusätzlich zu SameSite-Cookies vor CSRF. */
export function sameOrigin(request: NextRequest): boolean {
  const origin = request.headers.get("origin");
  if (origin) {
    return origin === new URL(env().APP_URL).origin;
  }
  return request.headers.get("sec-fetch-site") === "same-origin";
}

export function jsonError(status: number, error: string, message?: string, headers?: Record<string, string>) {
  return NextResponse.json(message === undefined ? { error } : { error, message }, {
    status,
    headers: { ...NO_STORE, ...headers },
  });
}
