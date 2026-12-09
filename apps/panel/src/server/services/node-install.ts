import "server-only";
import { generateToken, hashToken } from "@gsp/shared/server";
import type { Node } from "@gsp/db";
import { logActivity } from "../activity";
import type { CurrentSession } from "../auth/session";
import { db } from "../db";
import { env } from "../env";
import {
  INSTALL_TOKEN_PATTERN,
  INSTALL_TOKEN_PREFIX,
  INSTALL_TOKEN_TTL_MS,
  nodeInstallCommand,
} from "../install/node-script";
import { rateLimit } from "../rate-limit";
import { getRequestMeta } from "../request";

const ATTEMPTS_PER_IP = 20;
const WINDOW_SECONDS = 15 * 60;

export interface NodeInstallCommand {
  command: string;
  expiresAt: Date;
}

/**
 * Erzeugt einen Installationsbefehl mit Einmal-Token (1 Stunde gültig). Ein neuer Befehl macht den
 * vorherigen ungültig; das Token selbst steht nur im Befehl, gespeichert wird sein Hash.
 */
export async function createNodeInstallCommand(
  actor: CurrentSession,
  id: string,
  now = new Date(),
): Promise<NodeInstallCommand | null> {
  const token = `${INSTALL_TOKEN_PREFIX}${generateToken(24)}`;
  const expiresAt = new Date(now.getTime() + INSTALL_TOKEN_TTL_MS);
  const updated = await db().node.updateMany({
    where: { id },
    data: { installTokenHash: hashToken(token), installTokenExpiresAt: expiresAt },
  });
  if (updated.count === 0) {
    return null;
  }
  const meta = await getRequestMeta();
  await logActivity({
    event: "admin:node.install-command",
    actorId: actor.user.id,
    ip: meta.ip,
    properties: { nodeId: id },
  });
  return { command: nodeInstallCommand(env().APP_URL, token), expiresAt };
}

export type InstallTokenResult =
  { status: "ok"; node: Node } | { status: "invalid" } | { status: "rate_limited" };

/**
 * Löst ein Einmal-Token ein (`GET /api/install/node/config`). Gültig nur einmal und bis zum Ablauf;
 * Fehlversuche werden pro IP gedrosselt.
 */
export async function redeemNodeInstallToken(
  authorization: string | null,
  now = new Date(),
): Promise<InstallTokenResult> {
  const { ip } = await getRequestMeta();
  const limit = await rateLimit(`node-install:ip:${ip ?? "unknown"}`, ATTEMPTS_PER_IP, WINDOW_SECONDS);
  if (!limit.allowed) {
    return { status: "rate_limited" };
  }
  const token = /^Bearer (\S+)$/.exec(authorization ?? "")?.[1] ?? "";
  if (!INSTALL_TOKEN_PATTERN.test(token)) {
    return { status: "invalid" };
  }
  const hash = hashToken(token);
  const node = await db().node.findUnique({ where: { installTokenHash: hash } });
  if (!node || !node.installTokenExpiresAt || node.installTokenExpiresAt <= now) {
    return { status: "invalid" };
  }
  // Atomar verbrauchen: Nur eine Anfrage kann das Token löschen.
  const consumed = await db().node.updateMany({
    where: { id: node.id, installTokenHash: hash },
    data: { installTokenHash: null, installTokenExpiresAt: null },
  });
  if (consumed.count === 0) {
    return { status: "invalid" };
  }
  await logActivity({
    event: "admin:node.installed",
    ip,
    properties: { nodeId: node.id },
  });
  return { status: "ok", node };
}
