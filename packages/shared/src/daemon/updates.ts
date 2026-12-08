import { z } from "zod";

/**
 * Update des Daemons per Panel (daemon/internal/selfupdate). Das Panel bietet die Binaries an, die
 * deploy/update.sh bereitgestellt hat (deploy/update/daemon/manifest.json); der Daemon lädt sie über
 * GET /api/remote/daemon/files/{name}, prüft sie und installiert sie über gsp-daemon-update.service.
 */

const daemonFileSchema = z.object({
  name: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  size: z
    .number()
    .int()
    .positive()
    .max(256 * 1024 * 1024),
});
export type DaemonFile = z.infer<typeof daemonFileSchema>;

/** POST /api/update; zugleich manifest.json von deploy/update.sh */
export const daemonManifestSchema = z.object({
  version: z.string().regex(/^[0-9A-Za-z][0-9A-Za-z._+-]{0,63}$/),
  /** Je Plattform, z. B. "linux-amd64" */
  binaries: z.record(z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/), daemonFileSchema),
  service: daemonFileSchema.optional(),
});
export type DaemonManifest = z.infer<typeof daemonManifestSchema>;

export const DAEMON_UPDATE_STATES = [
  "idle",
  "downloading",
  "staged",
  "applying",
  "succeeded",
  "failed",
] as const;
export type DaemonUpdateState = (typeof DAEMON_UPDATE_STATES)[number];

/** GET /api/update, Antwort auf POST /api/update */
export const daemonUpdateInfoSchema = z.object({
  /** Der Update-Dienst (gsp-daemon-update.path) ist auf der Node eingerichtet */
  available: z.boolean(),
  version: z.string().max(64),
  platform: z.string().max(64),
  status: z.object({
    state: z.enum(DAEMON_UPDATE_STATES),
    version: z.string().max(64),
    message: z.string().max(2000),
    at: z.iso.datetime({ offset: true }),
  }),
});
export type DaemonUpdateInfo = z.infer<typeof daemonUpdateInfoSchema>;

/** Namen der Dateien, die das Panel Nodes anbietet (nur aus dem Manifest). */
export function daemonManifestFiles(manifest: DaemonManifest): string[] {
  const names = Object.values(manifest.binaries).map((file) => file.name);
  if (manifest.service) {
    names.push(manifest.service.name);
  }
  return names;
}
