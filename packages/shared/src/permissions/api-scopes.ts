import { z } from "zod";
import { ADMIN_PERMISSIONS, type AdminPermission } from "./admin";
import { SERVER_PERMISSIONS, type ServerPermission } from "./server";

/**
 * Scopes für API-Keys.
 * - Konto-Scopes: Zugriff auf das eigene Konto
 * - Server-Scopes: dieselben Namen wie Server-Rechte; wirksam nur auf Servern, auf denen der Nutzer das Recht hat
 * - Admin-Scopes: "admin.<recht>"; wirksam nur, wenn der Nutzer das Admin-Recht hat
 * Platzhalter wie "control.*" oder "admin.*" sind erlaubt.
 */
export const ACCOUNT_SCOPES = ["account.read", "account.update", "servers.list", "servers.create"] as const;

export type AccountScope = (typeof ACCOUNT_SCOPES)[number];
export type AdminScope = `admin.${AdminPermission}`;
export type ApiScope = AccountScope | ServerPermission | AdminScope;

export const ADMIN_SCOPES: readonly AdminScope[] = ADMIN_PERMISSIONS.map(
  (permission) => `admin.${permission}` as const,
);

export const API_SCOPES: readonly ApiScope[] = [...ACCOUNT_SCOPES, ...SERVER_PERMISSIONS, ...ADMIN_SCOPES];

const scopeSet: ReadonlySet<string> = new Set(API_SCOPES);
const wildcardPrefixes: ReadonlySet<string> = new Set(
  API_SCOPES.flatMap((scope) => {
    const parts = scope.split(".");
    return parts.slice(0, -1).map((_, index) => `${parts.slice(0, index + 1).join(".")}.*`);
  }),
);

/** Erlaubt konkrete Scopes, "*" und Platzhalter, die mindestens einen bekannten Scope treffen. */
export function isValidApiScope(value: string): boolean {
  return value === "*" || scopeSet.has(value) || wildcardPrefixes.has(value);
}

export const apiScopeSchema = z.string().refine(isValidApiScope, { error: "Unbekannter Scope" });

export const apiScopeListSchema = z
  .array(apiScopeSchema)
  .min(1)
  .transform((list) => Array.from(new Set(list)));
