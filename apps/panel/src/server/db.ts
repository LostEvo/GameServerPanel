import "server-only";
import { createDatabaseClient, type DatabaseClient } from "@gsp/db";
import { env } from "./env";

const globalForDb = globalThis as typeof globalThis & { __gspDb?: DatabaseClient };

/** Ein Client pro Prozess; im Entwicklungsmodus übersteht er Hot-Reloads. */
export function db(): DatabaseClient {
  if (!globalForDb.__gspDb) {
    globalForDb.__gspDb = createDatabaseClient({ url: env().DATABASE_URL });
  }
  return globalForDb.__gspDb;
}
