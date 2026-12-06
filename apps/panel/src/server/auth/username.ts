import "server-only";
import { randomInt } from "node:crypto";
import { db } from "../db";

/** Macht aus einem Anzeigenamen einen gültigen Benutzernamen (a–z, 0–9, _ und -; 3–32 Zeichen). */
export function slugifyUsername(input: string): string {
  const slug = input
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/ß/g, "ss")
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^[-_]+|[-_]+$/g, "")
    .replace(/-{2,}/g, "-")
    .slice(0, 24);
  return slug.length >= 3 ? slug : `user-${slug}`.replace(/-$/, "").padEnd(8, "0");
}

/** Freier Benutzername auf Basis des Vorschlags; bei Kollision mit Zufallszahl. */
export async function generateUniqueUsername(proposal: string): Promise<string> {
  const base = slugifyUsername(proposal);
  if (!(await db().user.findUnique({ where: { username: base }, select: { id: true } }))) {
    return base;
  }
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const candidate = `${base.slice(0, 26)}-${randomInt(1000, 999_999)}`;
    if (!(await db().user.findUnique({ where: { username: candidate }, select: { id: true } }))) {
      return candidate;
    }
  }
  throw new Error("Kein freier Benutzername gefunden.");
}
