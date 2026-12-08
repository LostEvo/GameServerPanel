import "server-only";
import type { BackupRow } from "./services/backups";

/** Darstellung eines Backups in der Client-API */
export function apiBackup(backup: BackupRow) {
  return {
    id: backup.id,
    uuid: backup.uuid,
    name: backup.name,
    status: backup.restoring ? "restoring" : backup.status,
    error: backup.error,
    bytes: Number(backup.bytes),
    checksum: backup.checksum,
    locked: backup.locked,
    target: backup.target,
    createdAt: backup.createdAt.toISOString(),
    completedAt: backup.completedAt?.toISOString() ?? null,
    progress: backup.progress,
  };
}
