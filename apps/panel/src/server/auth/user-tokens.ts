import "server-only";
import type { Prisma, UserToken, UserTokenType } from "@gsp/db";
import { generateToken, hashToken } from "@gsp/shared/server";
import { db } from "../db";

export const TOKEN_TTL_MS: Record<UserTokenType, number> = {
  EMAIL_VERIFY: 48 * 60 * 60 * 1000,
  PASSWORD_RESET: 60 * 60 * 1000,
  EMAIL_CHANGE: 24 * 60 * 60 * 1000,
  TWO_FACTOR_CHALLENGE: 10 * 60 * 1000,
};

/** Erzeugt ein Einmal-Token; ältere offene Tokens desselben Typs werden ungültig. Rückgabe: Klartext-Token. */
export async function issueUserToken(
  userId: string,
  type: UserTokenType,
  payload?: Prisma.InputJsonObject,
  ttlMs: number = TOKEN_TTL_MS[type],
): Promise<string> {
  const token = generateToken(32);
  await db().$transaction([
    db().userToken.deleteMany({ where: { userId, type, usedAt: null } }),
    db().userToken.create({
      data: {
        userId,
        type,
        tokenHash: hashToken(token),
        payload: payload ?? undefined,
        expiresAt: new Date(Date.now() + ttlMs),
      },
    }),
  ]);
  return token;
}

/** Sucht ein gültiges, unbenutztes Token, ohne es zu verbrauchen. */
export async function findValidUserToken(type: UserTokenType, token: string): Promise<UserToken | null> {
  const row = await db().userToken.findUnique({ where: { tokenHash: hashToken(token) } });
  if (!row || row.type !== type || row.usedAt !== null || row.expiresAt.getTime() <= Date.now()) {
    return null;
  }
  return row;
}

/** Verbraucht ein Token atomar; gibt es nur einmal zurück, auch bei parallelen Anfragen. */
export async function consumeUserToken(type: UserTokenType, token: string): Promise<UserToken | null> {
  const row = await findValidUserToken(type, token);
  if (!row) {
    return null;
  }
  const result = await db().userToken.updateMany({
    where: { id: row.id, usedAt: null },
    data: { usedAt: new Date() },
  });
  return result.count === 1 ? row : null;
}
