import "server-only";
import { cache } from "react";
import { headers } from "next/headers";
import { isIP } from "node:net";
import { env } from "./env";

export interface RequestMeta {
  ip: string | null;
  userAgent: string | null;
}

function firstValidIp(value: string | null): string | null {
  if (!value) {
    return null;
  }
  for (const part of value.split(",")) {
    const candidate = part.trim().replace(/^\[|\]$/g, "");
    if (isIP(candidate)) {
      return candidate;
    }
  }
  return null;
}

/** IP und User-Agent der aktuellen Anfrage. Hinter einem Proxy kommt die IP aus X-Forwarded-For bzw. X-Real-IP. */
export async function getRequestMeta(): Promise<RequestMeta> {
  const headerStore = await headers();
  const ip = env().TRUST_PROXY
    ? (firstValidIp(headerStore.get("x-forwarded-for")) ?? firstValidIp(headerStore.get("x-real-ip")))
    : null;
  const userAgent = headerStore.get("user-agent");
  return { ip, userAgent: userAgent ? userAgent.slice(0, 512) : null };
}

/**
 * Zeitpunkt der aktuellen Anfrage in Millisekunden. Pro Request gecacht, damit Layout und Seite
 * denselben Bezugspunkt verwenden (z. B. für „online/offline“ und relative Zeitangaben).
 */
export const requestTime = cache((): number => Date.now());
