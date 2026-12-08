import { BlockList, isIP } from "node:net";
import { generateId, generateToken, hashToken } from "./crypto";

/**
 * API-Keys haben die Form "gsp_<8 Zeichen>.<43 Zeichen>". Der vordere Teil (Präfix) ist öffentlich und dient
 * zum Nachschlagen, gespeichert wird nur der SHA-256-Hash des geheimen Teils.
 */
const API_KEY_PATTERN = /^(gsp_[a-z0-9]{8})\.([A-Za-z0-9_-]{43})$/;

export interface NewApiKey {
  prefix: string;
  keyHash: string;
  /** Wird nur einmal angezeigt */
  token: string;
}

export function createApiKeyToken(): NewApiKey {
  const prefix = `gsp_${generateId(8)}`;
  const secret = generateToken(32);
  return { prefix, keyHash: hashToken(secret), token: `${prefix}.${secret}` };
}

export function parseApiKeyToken(token: string): { prefix: string; secretHash: string } | null {
  const match = API_KEY_PATTERN.exec(token);
  if (!match?.[1] || !match[2]) {
    return null;
  }
  return { prefix: match[1], secretHash: hashToken(match[2]) };
}

/** Liest "Authorization: Bearer <key>"; andere Schemata gelten als fehlend. */
export function bearerToken(header: string | null): string | null {
  if (!header) {
    return null;
  }
  const match = /^Bearer\s+(\S+)\s*$/i.exec(header);
  return match?.[1] ?? null;
}

function splitEntry(entry: string): { address: string; prefix: number | null } | null {
  const [address = "", prefixText, ...rest] = entry.trim().split("/");
  const family = isIP(address);
  if (family === 0 || rest.length > 0) {
    return null;
  }
  if (prefixText === undefined) {
    return { address, prefix: null };
  }
  if (!/^\d{1,3}$/.test(prefixText)) {
    return null;
  }
  const prefix = Number(prefixText);
  return prefix <= (family === 4 ? 32 : 128) ? { address, prefix } : null;
}

/** Prüft einen Eintrag der IP-Liste: einzelne IPv4/IPv6-Adresse oder Netz in CIDR-Schreibweise. */
export function isValidIpEntry(entry: string): boolean {
  return splitEntry(entry) !== null;
}

/** Erlaubt eine leere Liste alle Adressen; sonst muss die IP in einem Eintrag liegen. */
export function ipAllowed(entries: readonly string[], ip: string | null): boolean {
  if (entries.length === 0) {
    return true;
  }
  const family = ip ? isIP(ip) : 0;
  if (!ip || family === 0) {
    return false;
  }
  const list = new BlockList();
  for (const entry of entries) {
    const parsed = splitEntry(entry);
    if (!parsed) {
      continue;
    }
    const type = isIP(parsed.address) === 4 ? "ipv4" : "ipv6";
    if (parsed.prefix === null) {
      list.addAddress(parsed.address, type);
    } else {
      list.addSubnet(parsed.address, parsed.prefix, type);
    }
  }
  return list.check(ip, family === 4 ? "ipv4" : "ipv6");
}
