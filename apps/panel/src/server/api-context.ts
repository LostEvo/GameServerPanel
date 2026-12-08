import "server-only";
import { AsyncLocalStorage } from "node:async_hooks";

/** API-Key der laufenden Anfrage, damit Aktivitäten ihm zugeordnet werden, ohne ihn durch jeden Service zu reichen. */
const storage = new AsyncLocalStorage<{ apiKeyId: string }>();

export function runWithApiKey<T>(apiKeyId: string, fn: () => Promise<T>): Promise<T> {
  return storage.run({ apiKeyId }, fn);
}

export function currentApiKeyId(): string | null {
  return storage.getStore()?.apiKeyId ?? null;
}
