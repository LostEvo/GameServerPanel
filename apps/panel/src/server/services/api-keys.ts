import "server-only";
import type { Session } from "@gsp/db";
import { apiScopeListSchema, hasPermission, type AdminPermission, type ServerPermission } from "@gsp/shared";
import { createApiKeyToken, ipAllowed, parseApiKeyToken, safeEqual } from "@gsp/shared/server";
import { logActivity } from "../activity";
import { resolveAdminPermissions } from "../auth/permissions";
import { resolveServerAccess, type ServerAccess } from "../auth/server-access";
import type { CurrentSession } from "../auth/session";
import { db } from "../db";
import { getRequestMeta } from "../request";
import { getAllSettings } from "../settings";

/** Höchstzahl der API-Keys pro Konto */
export const API_KEYS_PER_USER = 25;
/** lastUsedAt wird höchstens einmal pro Minute geschrieben */
const LAST_USED_WRITE_INTERVAL_MS = 60 * 1000;

export interface ApiKeyRow {
  id: string;
  name: string;
  prefix: string;
  scopes: string[];
  allowedIps: string[];
  lastUsedAt: Date | null;
  expiresAt: Date | null;
  createdAt: Date;
}

function stringList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : [];
}

export async function listApiKeys(userId: string): Promise<ApiKeyRow[]> {
  const keys = await db().apiKey.findMany({ where: { userId }, orderBy: { createdAt: "asc" } });
  return keys.map((key) => ({
    id: key.id,
    name: key.name,
    prefix: key.prefix,
    scopes: stringList(key.scopes),
    allowedIps: stringList(key.allowedIps),
    lastUsedAt: key.lastUsedAt,
    expiresAt: key.expiresAt,
    createdAt: key.createdAt,
  }));
}

export interface CreateApiKeyInput {
  name: string;
  scopes: string[];
  allowedIps: string[];
  expiresAt: Date | null;
}

export type CreateApiKeyResult =
  { status: "ok"; token: string; prefix: string } | { status: "error"; error: "limit" | "invalid_scopes" };

/** Legt einen Key an; der Klartext wird nur hier zurückgegeben. */
export async function createApiKey(
  current: CurrentSession,
  input: CreateApiKeyInput,
): Promise<CreateApiKeyResult> {
  const scopes = apiScopeListSchema.safeParse(input.scopes);
  if (!scopes.success) {
    return { status: "error", error: "invalid_scopes" };
  }
  if ((await db().apiKey.count({ where: { userId: current.user.id } })) >= API_KEYS_PER_USER) {
    return { status: "error", error: "limit" };
  }
  const key = createApiKeyToken();
  await db().apiKey.create({
    data: {
      userId: current.user.id,
      name: input.name,
      prefix: key.prefix,
      keyHash: key.keyHash,
      scopes: scopes.data,
      allowedIps: input.allowedIps,
      expiresAt: input.expiresAt,
    },
  });
  const meta = await getRequestMeta();
  await logActivity({
    event: "account:api-key.created",
    actorId: current.user.id,
    ip: meta.ip,
    properties: { name: input.name, prefix: key.prefix, scopes: scopes.data },
  });
  return { status: "ok", token: key.token, prefix: key.prefix };
}

/** Löscht einen eigenen Key; Anfragen damit schlagen sofort fehl. */
export async function deleteApiKey(current: CurrentSession, id: string): Promise<boolean> {
  const key = await db().apiKey.findFirst({ where: { id, userId: current.user.id } });
  if (!key) {
    return false;
  }
  await db().apiKey.delete({ where: { id: key.id } });
  const meta = await getRequestMeta();
  await logActivity({
    event: "account:api-key.deleted",
    actorId: current.user.id,
    ip: meta.ip,
    properties: { name: key.name, prefix: key.prefix },
  });
  return true;
}

// ───────────────────────────── Anmeldung per Key ─────────────────────────────

export interface ApiPrincipal {
  /** Nutzer des Keys; die Sitzung ist nur ein Platzhalter für Services, die eine CurrentSession erwarten */
  current: CurrentSession;
  key: { id: string; name: string; scopes: string[] };
}

export type ApiAuthError = "invalid_key" | "expired" | "ip_not_allowed";

export type ApiAuthResult = { ok: true; principal: ApiPrincipal } | { ok: false; error: ApiAuthError };

/**
 * Prüft einen Bearer-Key. Gesperrte Nutzer, abgelaufene Keys und Anfragen von nicht freigegebenen IPs werden
 * abgelehnt; unbekannte und falsche Keys sind nicht voneinander unterscheidbar.
 */
export async function authenticateApiKey(token: string, ip: string | null): Promise<ApiAuthResult> {
  const parsed = parseApiKeyToken(token);
  if (!parsed) {
    return { ok: false, error: "invalid_key" };
  }
  const key = await db().apiKey.findUnique({
    where: { prefix: parsed.prefix },
    include: { user: { include: { adminRole: true } } },
  });
  if (!key || !safeEqual(key.keyHash, parsed.secretHash) || key.user.suspended) {
    return { ok: false, error: "invalid_key" };
  }
  const now = new Date();
  if (key.expiresAt && key.expiresAt.getTime() <= now.getTime()) {
    return { ok: false, error: "expired" };
  }
  if (!ipAllowed(stringList(key.allowedIps), ip)) {
    return { ok: false, error: "ip_not_allowed" };
  }
  if (!key.lastUsedAt || now.getTime() - key.lastUsedAt.getTime() > LAST_USED_WRITE_INTERVAL_MS) {
    await db()
      .apiKey.update({ where: { id: key.id }, data: { lastUsedAt: now } })
      .catch((error: unknown) => {
        console.error("lastUsedAt konnte nicht gespeichert werden", error);
      });
  }
  const { user } = key;
  const adminPermissions = resolveAdminPermissions(user);
  const session: Session = {
    id: `api:${key.id}`,
    tokenHash: "",
    userId: user.id,
    expiresAt: key.expiresAt ?? new Date(now.getTime() + 60_000),
    ip,
    userAgent: null,
    mfaPending: false,
    createdAt: now,
    lastActiveAt: now,
  };
  return {
    ok: true,
    principal: {
      current: { session, user, adminPermissions, isAdmin: adminPermissions.length > 0 },
      key: { id: key.id, name: key.name, scopes: stringList(key.scopes) },
    },
  };
}

/** Konto-Scopes wie account.read oder servers.list */
export function keyAllows(principal: ApiPrincipal, scope: string): boolean {
  return hasPermission(principal.key.scopes, scope);
}

/**
 * Admin-Recht über die API: Key-Scope admin.<recht> und das Recht des Nutzers. Ist 2FA für Admins Pflicht,
 * gelten Admin-Scopes erst, wenn der Nutzer 2FA eingerichtet hat.
 */
export async function keyAllowsAdmin(principal: ApiPrincipal, permission: AdminPermission): Promise<boolean> {
  if (!keyAllows(principal, `admin.${permission}`)) {
    return false;
  }
  if (!hasPermission(principal.current.adminPermissions, permission)) {
    return false;
  }
  const settings = await getAllSettings();
  return !settings.auth.enforceAdminTwoFactor || principal.current.user.totpEnabledAt !== null;
}

/**
 * Zugriff auf einen Server über die API: die Rechte des Nutzers, beschränkt auf die Scopes des Keys. Ohne
 * irgendein wirksames Recht ist der Server für den Key unsichtbar.
 */
export async function apiServerAccess(
  principal: ApiPrincipal,
  shortId: string,
): Promise<ServerAccess | null> {
  const access = await resolveServerAccess(principal.current, shortId);
  if (!access) {
    return null;
  }
  const permissions = access.permissions.filter((permission: ServerPermission) =>
    keyAllows(principal, permission),
  );
  return permissions.length > 0 || keyAllows(principal, "servers.list") ? { ...access, permissions } : null;
}
