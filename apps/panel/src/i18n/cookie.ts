import "server-only";
import { cookies } from "next/headers";
import type { Locale } from "@gsp/shared";
import { secureCookies } from "@/server/env";
import { LOCALE_COOKIE } from "./locale";

export async function setLocaleCookie(locale: Locale): Promise<void> {
  const cookieStore = await cookies();
  cookieStore.set(LOCALE_COOKIE, locale, {
    path: "/",
    maxAge: 60 * 60 * 24 * 365,
    sameSite: "lax",
    httpOnly: false,
    secure: secureCookies(),
  });
}
