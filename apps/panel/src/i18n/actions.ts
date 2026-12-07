"use server";

import { revalidatePath } from "next/cache";
import { getCurrentSession } from "@/server/auth/session";
import { db } from "@/server/db";
import { setLocaleCookie } from "./cookie";
import { isLocale } from "./locale";

/** Setzt die Sprache im Cookie und, falls angemeldet, dauerhaft im Konto. */
export async function setLocaleAction(locale: string): Promise<void> {
  if (!isLocale(locale)) {
    return;
  }
  await setLocaleCookie(locale);
  const current = await getCurrentSession();
  if (current && !current.session.mfaPending) {
    await db().user.update({ where: { id: current.user.id }, data: { locale } });
  }
  revalidatePath("/", "layout");
}
