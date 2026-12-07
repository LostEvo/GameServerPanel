import { z } from "zod";

/**
 * Umzug der Dateien eines Servers aus Pelican (Wings) auf die Node: GET/POST/DELETE
 * /api/servers/{uuid}/import im Daemon (daemon/internal/pelican).
 *
 * - none:      noch nichts passiert (oder an Pelican zurückgegeben)
 * - moving:    Dateien werden übernommen
 * - imported:  Dateien liegen auf der Node; der Rückweg ist offen, bis der Import abgeschlossen wird
 * - reverting: Dateien gehen an Pelican zurück
 * - failed:    abgebrochen; dieselbe Aktion setzt fort
 */
export const DAEMON_IMPORT_STATES = ["none", "moving", "imported", "reverting", "failed"] as const;
export type DaemonImportState = (typeof DAEMON_IMPORT_STATES)[number];

export const DAEMON_IMPORT_DIRECTIONS = ["import", "revert"] as const;
export type DaemonImportDirection = (typeof DAEMON_IMPORT_DIRECTIONS)[number];

/** Zustand des Pelican-Containers (Wings benennt ihn nach der Server-UUID). */
export const PELICAN_CONTAINER_STATES = ["missing", "stopped", "running", "unknown"] as const;

export const daemonImportStatusSchema = z.object({
  state: z.enum(DAEMON_IMPORT_STATES),
  direction: z.enum(DAEMON_IMPORT_DIRECTIONS).nullable(),
  /** rename: sofort (dasselbe Dateisystem); copy: kopiert und Original gelöscht */
  method: z.enum(["rename", "copy"]).nullable(),
  bytesTotal: z.number().int().nonnegative(),
  bytesDone: z.number().int().nonnegative(),
  error: z.string().nullable(),
  source: z.object({
    path: z.string(),
    exists: z.boolean(),
    container: z.enum(PELICAN_CONTAINER_STATES),
  }),
  updatedAt: z.iso.datetime({ offset: true }).nullable(),
});
export type DaemonImportStatus = z.infer<typeof daemonImportStatusSchema>;
