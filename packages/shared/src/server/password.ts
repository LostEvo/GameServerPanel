import { hash, verify } from "@node-rs/argon2";

/** Parameter nach OWASP-Empfehlung für argon2id (19 MiB, 2 Durchläufe). */
const ARGON2_OPTIONS = {
  algorithm: 2,
  memoryCost: 19_456,
  timeCost: 2,
  parallelism: 1,
} as const;

export async function hashPassword(password: string): Promise<string> {
  return hash(password, ARGON2_OPTIONS);
}

/**
 * Prüft ein Passwort gegen einen gespeicherten Hash.
 * Unterstützt argon2id (eigene Hashes) und bcrypt (aus Pelican/Pterodactyl importiert).
 * `needsRehash` ist true, wenn der Hash beim nächsten erfolgreichen Login auf argon2id umgestellt werden soll.
 */
export async function verifyPassword(
  passwordHash: string,
  password: string,
): Promise<{ valid: boolean; needsRehash: boolean }> {
  if (passwordHash.startsWith("$argon2")) {
    const valid = await verify(passwordHash, password);
    return { valid, needsRehash: false };
  }
  if (/^\$2[aby]\$/.test(passwordHash)) {
    const { compare } = await import("bcryptjs");
    const valid = await compare(password, passwordHash);
    return { valid, needsRehash: valid };
  }
  return { valid: false, needsRehash: false };
}
