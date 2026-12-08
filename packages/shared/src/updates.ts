import { z } from "zod";

/**
 * Austausch zwischen Panel und deploy/update.sh über den Ordner deploy/update (im Container /update):
 *   updater.json   vorhanden, sobald `deploy/update.sh install` den Update-Dienst eingerichtet hat
 *   state.json     Ergebnis der letzten Suche nach Updates
 *   status.json    Zustand des letzten bzw. laufenden Updates
 *   update.log     Ausgabe des letzten Laufs
 *   inbox/*.json   Aufträge des Panels (check | update); gsp-update.path startet deploy/update.sh
 *   daemon/        Daemon-Binaries und manifest.json für die Nodes
 */

export const UPDATE_MODES = ["git", "release"] as const;
export type UpdateMode = (typeof UPDATE_MODES)[number];

const timestamp = z.iso.datetime({ offset: true });

export const updaterInfoSchema = z.object({
  mode: z.enum(UPDATE_MODES),
  installedAt: timestamp,
});
export type UpdaterInfo = z.infer<typeof updaterInfoSchema>;

export const updaterStateSchema = z.object({
  mode: z.enum(UPDATE_MODES),
  /** Version, mit der das Panel läuft */
  current: z.string().max(128),
  latest: z.string().max(128),
  updateAvailable: z.boolean(),
  /** Nur im Git-Betrieb: Commits, die noch fehlen */
  behind: z.number().int().nonnegative(),
  commits: z.array(z.object({ sha: z.string().max(64), subject: z.string().max(1000) })).max(100),
  checkedAt: timestamp,
  error: z.string().max(2000).nullable(),
});
export type UpdaterState = z.infer<typeof updaterStateSchema>;

export const UPDATER_STATUS_STATES = ["running", "succeeded", "failed"] as const;

export const updaterStatusSchema = z.object({
  id: z.string().max(64),
  action: z.string().max(32),
  state: z.enum(UPDATER_STATUS_STATES),
  message: z.string().max(2000),
  from: z.string().max(128),
  to: z.string().max(128),
  startedAt: timestamp,
  finishedAt: timestamp.nullable(),
});
export type UpdaterStatus = z.infer<typeof updaterStatusSchema>;

export const UPDATE_REQUEST_ACTIONS = ["check", "update"] as const;
export type UpdateRequestAction = (typeof UPDATE_REQUEST_ACTIONS)[number];

/** Ein Update, das so lange als "running" gemeldet wird, gilt als hängengeblieben. */
export const UPDATER_STALE_MS = 60 * 60 * 1000;

/** Nach dieser Zeit fragt das Panel eine Node erneut an, wenn ihr Update nicht angekommen ist. */
export const DAEMON_UPDATE_RETRY_MS = 30 * 60 * 1000;
