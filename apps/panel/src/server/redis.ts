import "server-only";
import { Redis } from "ioredis";
import { env } from "./env";

const globalForRedis = globalThis as typeof globalThis & { __gspRedis?: Redis };

export function redis(): Redis {
  if (!globalForRedis.__gspRedis) {
    globalForRedis.__gspRedis = new Redis(env().REDIS_URL, {
      lazyConnect: false,
      maxRetriesPerRequest: 2,
      enableOfflineQueue: false,
      connectionName: "gsp-panel",
    });
    // Verbindungsfehler werden über Health-Checks sichtbar; ohne Listener würde ioredis sie als unbehandelt melden.
    globalForRedis.__gspRedis.on("error", () => undefined);
  }
  return globalForRedis.__gspRedis;
}
