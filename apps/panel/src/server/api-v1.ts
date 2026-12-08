import "server-only";
import { NextResponse, type NextRequest } from "next/server";
import type { z } from "zod";
import { bearerToken } from "@gsp/shared/server";
import { runWithApiKey } from "./api-context";
import { jsonError, NO_STORE } from "./api-route";
import { readLimited } from "./file-response";
import { rateLimit } from "./rate-limit";
import { getRequestMeta } from "./request";
import { authenticateApiKey, type ApiPrincipal } from "./services/api-keys";

/** Anfragen pro Key und Minute */
const REQUESTS_PER_MINUTE = 240;
/** Fehlgeschlagene Anmeldungen pro IP und Minute */
const FAILED_AUTH_PER_MINUTE = 30;
/** Größe eines JSON-Rumpfs (Dateiinhalte gehen als Rohdaten, nicht als JSON) */
export const API_MAX_JSON_BYTES = 64 * 1024;

export function apiJson(data: unknown, status = 200): NextResponse {
  return NextResponse.json(data, { status, headers: NO_STORE });
}

export const apiForbidden = () => jsonError(403, "forbidden", "Dem API-Key fehlt der nötige Scope.");
export const apiNotFound = () => jsonError(404, "not_found");

const AUTH_MESSAGES = {
  missing: "Authorization: Bearer <API-Key> fehlt.",
  invalid_key: "Der API-Key ist ungültig.",
  expired: "Der API-Key ist abgelaufen.",
  ip_not_allowed: "Der API-Key ist für diese IP-Adresse nicht freigegeben.",
} as const;

/**
 * Rahmen für alle Endpunkte unter /api/v1: Anmeldung per API-Key (keine Cookies, daher kein CSRF), Rate-Limits
 * und Zuordnung der Aktivitäten zum Key.
 */
export function apiHandler<P>(
  handler: (input: {
    request: NextRequest;
    principal: ApiPrincipal;
    params: P;
  }) => Response | Promise<Response>,
) {
  return async (request: NextRequest, context: { params: Promise<P> }): Promise<Response> => {
    const meta = await getRequestMeta();
    const token = bearerToken(request.headers.get("authorization"));
    const auth = token ? await authenticateApiKey(token, meta.ip) : null;
    if (!auth?.ok) {
      const limited = await rateLimit(`api-auth:${meta.ip ?? "unknown"}`, FAILED_AUTH_PER_MINUTE, 60);
      if (!limited.allowed) {
        return jsonError(429, "rate_limited", undefined, {
          "Retry-After": String(limited.retryAfterSeconds),
        });
      }
      const error = auth ? auth.error : "missing";
      return jsonError(
        error === "ip_not_allowed" ? 403 : 401,
        error === "missing" ? "unauthorized" : error,
        AUTH_MESSAGES[error],
        {
          "WWW-Authenticate": 'Bearer realm="gsp"',
        },
      );
    }
    const { principal } = auth;
    const limited = await rateLimit(`api-key:${principal.key.id}`, REQUESTS_PER_MINUTE, 60);
    if (!limited.allowed) {
      return jsonError(429, "rate_limited", undefined, { "Retry-After": String(limited.retryAfterSeconds) });
    }
    const params = await context.params;
    return runWithApiKey(principal.key.id, async () => handler({ request, principal, params }));
  };
}

/** Liest einen JSON-Rumpf mit Größengrenze und Schema; liefert sonst eine fertige Fehlerantwort. */
export async function readApiJson<T extends z.ZodType>(
  request: NextRequest,
  schema: T,
): Promise<{ ok: true; data: z.infer<T> } | { ok: false; response: NextResponse }> {
  const text = await readLimited(request, API_MAX_JSON_BYTES);
  if (text === null) {
    return { ok: false, response: jsonError(413, "body_too_large") };
  }
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return { ok: false, response: jsonError(400, "invalid_json") };
  }
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    return {
      ok: false,
      response: NextResponse.json(
        {
          error: "invalid_body",
          issues: parsed.error.issues.map((issue) => ({
            path: issue.path.join("."),
            message: issue.message,
          })),
        },
        { status: 422, headers: NO_STORE },
      ),
    };
  }
  return { ok: true, data: parsed.data };
}
