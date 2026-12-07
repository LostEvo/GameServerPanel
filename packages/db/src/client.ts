import { PrismaMariaDb } from "@prisma/adapter-mariadb";
import { PrismaClient } from "./generated/prisma/client";

export type DatabaseClient = PrismaClient;

export interface CreateClientOptions {
  /** mysql:// oder mariadb:// – Prisma-Adapter nutzt intern den MariaDB-Treiber. */
  url: string;
  /** Größe des Verbindungspools; Standard 10. */
  connectionLimit?: number;
  logQueries?: boolean;
}

/** Wandelt eine Prisma-URL in die Pool-Konfiguration des MariaDB-Treibers um. */
export function poolConfigFromUrl(url: string, connectionLimit = 10) {
  const parsed = new URL(url);
  if (parsed.protocol !== "mysql:" && parsed.protocol !== "mariadb:") {
    throw new Error("DATABASE_URL muss mit mysql:// oder mariadb:// beginnen.");
  }
  const database = decodeURIComponent(parsed.pathname.replace(/^\//, ""));
  if (database.length === 0) {
    throw new Error("DATABASE_URL enthält keinen Datenbanknamen.");
  }
  const limitParam =
    parsed.searchParams.get("connection_limit") ?? parsed.searchParams.get("connectionLimit");
  return {
    host: parsed.hostname,
    port: parsed.port ? Number(parsed.port) : 3306,
    user: decodeURIComponent(parsed.username),
    password: decodeURIComponent(parsed.password),
    database,
    connectionLimit: limitParam ? Number(limitParam) : connectionLimit,
    // BIGINT-Spalten (Metriken, Activity-IDs) als bigint, nicht als ungenaue number
    bigIntAsNumber: false,
    insertIdAsNumber: false,
  };
}

export function createDatabaseClient(options: CreateClientOptions): DatabaseClient {
  const adapter = new PrismaMariaDb(poolConfigFromUrl(options.url, options.connectionLimit));
  return new PrismaClient({
    adapter,
    log: options.logQueries ? ["query", "warn", "error"] : ["warn", "error"],
  });
}
