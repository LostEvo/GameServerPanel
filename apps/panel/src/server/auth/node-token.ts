import "server-only";
import { decryptSecret, safeEqual } from "@gsp/shared/server";
import type { Node } from "@gsp/db";
import { db } from "../db";
import { env } from "../env";

/**
 * Prüft "Authorization: Bearer <token_id>.<token>" einer Node. Der Token wird in konstanter Zeit
 * verglichen; ein unbekannter token_id und ein falscher Token ergeben dieselbe Antwort.
 */
export async function authenticateNode(authorization: string | null): Promise<Node | null> {
  const match = /^Bearer ([A-Za-z0-9]{16})\.([A-Za-z0-9_-]{16,128})$/.exec(authorization ?? "");
  if (!match) {
    return null;
  }
  const [, tokenId = "", token = ""] = match;
  const node = await db().node.findUnique({ where: { tokenId } });
  if (!node) {
    return null;
  }
  let expected: string;
  try {
    expected = decryptSecret(node.token, env().APP_KEY);
  } catch {
    return null;
  }
  return safeEqual(token, expected) ? node : null;
}
