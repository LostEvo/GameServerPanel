import { databaseCreateSchema } from "@gsp/shared";
import { apiForbidden, apiHandler, apiJson, apiNotFound, readApiJson } from "@/server/api-v1";
import { databaseErrorResponse } from "@/server/api-v1-errors";
import { canServer } from "@/server/auth/server-access";
import { apiServerAccess } from "@/server/services/api-keys";
import {
  createDatabase,
  listDatabases,
  revealDatabasePassword,
  type DatabaseRow,
} from "@/server/services/databases";

export const dynamic = "force-dynamic";

function apiDatabase(database: DatabaseRow, password?: string) {
  return {
    id: database.id,
    database: database.database,
    username: database.username,
    remote: database.remote,
    maxConnections: database.maxConnections,
    host: database.host,
    createdAt: database.createdAt.toISOString(),
    ...(password === undefined ? {} : { password }),
  };
}

/**
 * GET /api/v1/servers/{shortId}/databases (database.read). Mit ?include=password auch die Passwörter;
 * dafür braucht der Schlüssel database.view-password.
 */
export const GET = apiHandler<{ shortId: string }>(async ({ request, principal, params }) => {
  const access = await apiServerAccess(principal, params.shortId);
  if (!access) {
    return apiNotFound();
  }
  if (!canServer(access, "database.read")) {
    return apiForbidden();
  }
  const withPassword = request.nextUrl.searchParams.get("include") === "password";
  if (withPassword && !canServer(access, "database.view-password")) {
    return apiForbidden();
  }
  const overview = await listDatabases(access);
  if (!overview) {
    return apiNotFound();
  }
  const data = await Promise.all(
    overview.databases.map(async (database) => {
      if (!withPassword) {
        return apiDatabase(database);
      }
      const secret = await revealDatabasePassword(access, database.id);
      return apiDatabase(database, secret.status === "ok" ? secret.data.password : "");
    }),
  );
  return apiJson({ data, meta: { limit: overview.limit, hostAvailable: overview.hostAvailable } });
});

/** POST /api/v1/servers/{shortId}/databases {name, remote?} (database.create) → 201 */
export const POST = apiHandler<{ shortId: string }>(async ({ request, principal, params }) => {
  const access = await apiServerAccess(principal, params.shortId);
  if (!access) {
    return apiNotFound();
  }
  if (!canServer(access, "database.create")) {
    return apiForbidden();
  }
  const body = await readApiJson(request, databaseCreateSchema);
  if (!body.ok) {
    return body.response;
  }
  const result = await createDatabase(access, body.data);
  if (result.status !== "ok") {
    return databaseErrorResponse(result);
  }
  return apiJson({ data: { id: result.data.id } }, 201);
});
