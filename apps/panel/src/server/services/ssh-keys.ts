import "server-only";
import { Prisma } from "@gsp/db";
import { parseSshPublicKey, type SshKeyError } from "@gsp/shared/server";
import { logActivity } from "../activity";
import type { CurrentSession } from "../auth/session";
import { db } from "../db";
import { getRequestMeta } from "../request";

/** Höchstzahl gespeicherter SSH-Schlüssel pro Konto */
export const SSH_KEYS_PER_USER = 25;

export interface SshKeyRow {
  id: string;
  name: string;
  fingerprint: string;
  type: string;
  createdAt: Date;
}

export async function listSshKeys(userId: string): Promise<SshKeyRow[]> {
  const keys = await db().sshKey.findMany({
    where: { userId },
    orderBy: { createdAt: "asc" },
    select: { id: true, name: true, fingerprint: true, publicKey: true, createdAt: true },
  });
  return keys.map(({ publicKey, ...key }) => ({ ...key, type: publicKey.split(" ", 1)[0] ?? "" }));
}

export type AddSshKeyResult =
  { status: "ok" } | { status: "error"; error: SshKeyError | "duplicate" | "limit" };

/** Speichert einen öffentlichen Schlüssel (ohne Kommentar); jeder Schlüssel nur einmal pro Konto. */
export async function addSshKey(
  current: CurrentSession,
  name: string,
  publicKey: string,
): Promise<AddSshKeyResult> {
  const parsed = parseSshPublicKey(publicKey);
  if (!parsed.ok) {
    return { status: "error", error: parsed.error };
  }
  const count = await db().sshKey.count({ where: { userId: current.user.id } });
  if (count >= SSH_KEYS_PER_USER) {
    return { status: "error", error: "limit" };
  }
  try {
    await db().sshKey.create({
      data: {
        userId: current.user.id,
        name,
        fingerprint: parsed.key.fingerprint,
        publicKey: parsed.key.publicKey,
      },
    });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      return { status: "error", error: "duplicate" };
    }
    throw error;
  }
  const meta = await getRequestMeta();
  await logActivity({
    event: "account:ssh-key.created",
    actorId: current.user.id,
    ip: meta.ip,
    properties: { name, fingerprint: parsed.key.fingerprint },
  });
  return { status: "ok" };
}

/**
 * Löscht einen Schlüssel. Neue SFTP-Anmeldungen damit schlagen sofort fehl; bestehende Verbindungen laufen
 * bis zum Trennen weiter.
 */
export async function deleteSshKey(current: CurrentSession, id: string): Promise<boolean> {
  const key = await db().sshKey.findFirst({ where: { id, userId: current.user.id } });
  if (!key) {
    return false;
  }
  await db().sshKey.delete({ where: { id: key.id } });
  const meta = await getRequestMeta();
  await logActivity({
    event: "account:ssh-key.deleted",
    actorId: current.user.id,
    ip: meta.ip,
    properties: { name: key.name, fingerprint: key.fingerprint },
  });
  return true;
}
