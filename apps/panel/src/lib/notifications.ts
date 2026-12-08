import type { NotificationEvent } from "@gsp/shared";

/** Schlüssel in den Übersetzungen: "server.crashed" → "server_crashed" (Punkte trennen in next-intl Ebenen) */
export function notificationEventKey<E extends NotificationEvent>(
  event: E,
): E extends `${infer A}.${infer B}` ? `${A}_${B}` : never {
  return event.replace(".", "_") as E extends `${infer A}.${infer B}` ? `${A}_${B}` : never;
}
