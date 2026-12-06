import "server-only";
import { randomInt } from "node:crypto";
import { hashToken } from "@gsp/shared/server";
import { db } from "../db";

export const RECOVERY_CODE_COUNT = 10;
const ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789";

/** Format "xxxxx-xxxxx" ohne leicht verwechselbare Zeichen (0/o, 1/l/i). */
export function generateRecoveryCode(): string {
  let raw = "";
  for (let index = 0; index < 10; index += 1) {
    raw += ALPHABET.charAt(randomInt(ALPHABET.length));
  }
  return `${raw.slice(0, 5)}-${raw.slice(5)}`;
}

export function normalizeRecoveryCode(input: string): string {
  const compact = input.toLowerCase().replace(/[^a-z0-9]/g, "");
  return compact.length === 10 ? `${compact.slice(0, 5)}-${compact.slice(5)}` : compact;
}

/** Ersetzt alle Recovery-Codes eines Nutzers; die Klartext-Codes werden nur einmal zurückgegeben. */
export async function replaceRecoveryCodes(userId: string): Promise<string[]> {
  const codes = Array.from({ length: RECOVERY_CODE_COUNT }, generateRecoveryCode);
  await db().$transaction([
    db().recoveryCode.deleteMany({ where: { userId } }),
    db().recoveryCode.createMany({ data: codes.map((code) => ({ userId, codeHash: hashToken(code) })) }),
  ]);
  return codes;
}

/** Verbraucht einen Recovery-Code; true bei Erfolg. */
export async function consumeRecoveryCode(userId: string, input: string): Promise<boolean> {
  const codeHash = hashToken(normalizeRecoveryCode(input));
  const result = await db().recoveryCode.updateMany({
    where: { userId, codeHash, usedAt: null },
    data: { usedAt: new Date() },
  });
  return result.count === 1;
}

export async function countRemainingRecoveryCodes(userId: string): Promise<number> {
  return db().recoveryCode.count({ where: { userId, usedAt: null } });
}
