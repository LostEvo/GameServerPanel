import { z } from "zod";

/**
 * Transfer eines Servers zwischen Nodes (daemon/internal/transfer).
 *
 * Ziel:   POST /api/transfers (Konfiguration) → prepared; die Quelle schickt die Dateien an
 *         POST /api/transfers/{uuid}/archive → receiving; danach frei oder failed.
 * Quelle: POST /api/servers/{uuid}/transfer → sending → sent (gesperrt, bis das Panel ihn löscht).
 */
export const DAEMON_TRANSFER_STATES = ["none", "sending", "sent", "prepared", "receiving", "failed"] as const;
export type DaemonTransferState = (typeof DAEMON_TRANSFER_STATES)[number];

/** GET /api/servers/{uuid}/transfer */
export const daemonTransferStatusSchema = z.object({
  direction: z.enum(["incoming", "outgoing"]).optional(),
  state: z.enum(DAEMON_TRANSFER_STATES),
  done: z.number().int().nonnegative(),
  total: z.number().int().nonnegative(),
  error: z.string().max(1000).optional(),
  startedAt: z.iso.datetime({ offset: true }).nullable(),
});
export type DaemonTransferStatus = z.infer<typeof daemonTransferStatusSchema>;

/** POST /api/servers/{uuid}/transfer an die Quelle */
export const daemonTransferSendSchema = z.object({
  /** Empfangs-Endpunkt des Ziels: <daemon-url>/api/transfers/{uuid}/archive */
  url: z.url(),
  /** Einmal-Token (Zweck transfer) für das Ziel */
  token: z.string().min(1).max(8192),
  /** Lokale Backups, die mit umziehen */
  backups: z.array(z.uuid()).max(1000),
});
export type DaemonTransferSend = z.infer<typeof daemonTransferSendSchema>;

/** POST /api/remote/servers/{uuid}/transfer: Ziel meldet Erfolg oder Fehler, Quelle nur Fehler. */
export const remoteTransferResultSchema = z.object({
  successful: z.boolean(),
  error: z.string().max(1000).optional(),
});
export type RemoteTransferResult = z.infer<typeof remoteTransferResultSchema>;

/** Fehlercodes des Daemons rund um Transfers. */
export const DAEMON_TRANSFER_ERRORS = [
  "transfer_running",
  "transfer_server_exists",
  "transfer_target_not_empty",
  "transfer_invalid_state",
  "transfer_failed",
  "transfers_disabled",
] as const;
