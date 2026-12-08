import "server-only";
import { SFTP_USERNAME_PATTERN, type SftpAuthRequest, type SftpAuthResponse } from "@gsp/shared";
import { hashPassword, verifyPassword } from "@gsp/shared/password";
import { parseSshPublicKey } from "@gsp/shared/server";
import { resolveAdminPermissions } from "../auth/permissions";
import { serverPermissionsFor } from "../auth/server-access";
import { db } from "../db";
import { rateLimit, resetRateLimit } from "../rate-limit";

const WINDOW_SECONDS = 15 * 60;
/** Fehlversuche je Benutzername und je IP; der Daemon drosselt zusätzlich pro Verbindung. */
const ATTEMPTS_PER_USERNAME = 10;
const ATTEMPTS_PER_IP = 60;

export type SftpAuthResult =
  | { status: "ok"; result: SftpAuthResponse }
  | { status: "denied" }
  | { status: "rate_limited"; retryAfterSeconds: number };

let dummyHash: Promise<string> | undefined;

/** Gleiche Rechenzeit für unbekannte Nutzer, damit sich Konten nicht erraten lassen. */
async function burnPasswordCheck(password: string): Promise<void> {
  dummyHash ??= hashPassword("timing-equalizer-password");
  await verifyPassword(await dummyHash, password);
}

/**
 * Prüft einen SFTP-Login für eine Node. Der Benutzername ist "<benutzername>.<shortId>"; der Server muss auf
 * dieser Node liegen, der Nutzer braucht file.sftp. Gesperrte Nutzer und Server werden abgewiesen.
 */
export async function authenticateSftp(nodeId: string, request: SftpAuthRequest): Promise<SftpAuthResult> {
  const username = request.username.trim().toLowerCase();
  const ip = request.ip === "" ? "unknown" : request.ip;
  const [byName, byIp] = await Promise.all([
    rateLimit(`sftp:name:${username}`, ATTEMPTS_PER_USERNAME, WINDOW_SECONDS),
    rateLimit(`sftp:ip:${ip}`, ATTEMPTS_PER_IP, WINDOW_SECONDS),
  ]);
  if (!byName.allowed || !byIp.allowed) {
    return {
      status: "rate_limited",
      retryAfterSeconds: Math.max(
        byName.allowed ? 0 : byName.retryAfterSeconds,
        byIp.allowed ? 0 : byIp.retryAfterSeconds,
      ),
    };
  }
  const match = SFTP_USERNAME_PATTERN.exec(username);
  if (!match) {
    if (request.type === "password") {
      await burnPasswordCheck(request.password);
    }
    return { status: "denied" };
  }
  const [, name = "", shortId = ""] = match;
  const user = await db().user.findUnique({
    where: { username: name },
    include: { adminRole: true },
  });

  let authenticated = false;
  if (request.type === "password") {
    if (!user?.passwordHash) {
      await burnPasswordCheck(request.password);
    } else {
      authenticated = (await verifyPassword(user.passwordHash, request.password)).valid;
    }
  } else if (user) {
    const parsed = parseSshPublicKey(request.publicKey);
    if (parsed.ok) {
      const key = await db().sshKey.findUnique({
        where: { userId_fingerprint: { userId: user.id, fingerprint: parsed.key.fingerprint } },
        select: { publicKey: true },
      });
      // Fingerabdruck und gespeicherter Schlüssel müssen übereinstimmen
      authenticated = key !== null && key.publicKey === parsed.key.publicKey;
    }
  }
  if (!user || !authenticated || user.suspended) {
    return { status: "denied" };
  }

  const server = await db().server.findFirst({
    where: { shortId, nodeId },
    select: {
      uuid: true,
      ownerId: true,
      status: true,
      subusers: { where: { userId: user.id }, select: { permissions: true } },
    },
  });
  if (
    !server ||
    server.status === "suspended" ||
    server.status === "importing" ||
    server.status === "transferring"
  ) {
    return { status: "denied" };
  }
  const access = serverPermissionsFor({
    userId: user.id,
    adminPermissions: resolveAdminPermissions(user),
    ownerId: server.ownerId,
    subuserPermissions: server.subusers[0] ? server.subusers[0].permissions : null,
  });
  if (!access || !access.permissions.includes("file.sftp")) {
    return { status: "denied" };
  }
  await resetRateLimit(`sftp:name:${username}`);
  return {
    status: "ok",
    result: {
      server: server.uuid,
      user: user.id,
      permissions: access.permissions.filter((permission) => permission.startsWith("file.")),
    },
  };
}
