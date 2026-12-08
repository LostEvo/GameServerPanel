import { BACKUP_IGNORE_LINE_MAX_LENGTH, BACKUP_IGNORE_MAX_LINES } from "../daemon/backups";

/** Höchstwerte für die Aufbewahrungsregeln eines Ziels */
export const RETENTION_MAX_COUNT = 1000;
export const RETENTION_MAX_DAYS = 3650;

/** Zeit, nach der ein Backup ohne Meldung des Daemons als abgebrochen gilt, wenn er es nicht mehr kennt */
export const BACKUP_STALE_GRACE_MS = 2 * 60 * 1000;

export interface RetentionCandidate {
  id: string;
  createdAt: Date;
  locked: boolean;
  successful: boolean;
}

export interface RetentionRule {
  /** Höchstzahl erfolgreicher Backups; null = keine Grenze */
  count: number | null;
  /** Höchstalter in Tagen; null = keine Grenze */
  days: number | null;
}

/**
 * Backups, die nach der Regel wegfallen (älteste zuerst). Betrachtet werden nur erfolgreiche, nicht
 * gesperrte Backups; das neueste davon bleibt immer erhalten, damit eine zu knappe Regel nie alle
 * Sicherungen löscht.
 */
export function backupsToPrune(
  backups: readonly RetentionCandidate[],
  rule: RetentionRule,
  now: Date,
): string[] {
  const candidates = backups
    .filter((backup) => backup.successful && !backup.locked)
    .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
  const cutoff = rule.days === null ? null : now.getTime() - rule.days * 24 * 60 * 60 * 1000;
  const prune: { id: string; createdAt: Date }[] = [];
  candidates.forEach((backup, index) => {
    if (index === 0) {
      return;
    }
    const tooMany = rule.count !== null && index >= rule.count;
    const tooOld = cutoff !== null && backup.createdAt.getTime() < cutoff;
    if (tooMany || tooOld) {
      prune.push(backup);
    }
  });
  return prune.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime()).map((backup) => backup.id);
}

/**
 * Ausnahmen aus dem Textfeld: eine pro Zeile, Leerzeilen und Kommentare (#) fallen weg, doppelte Einträge
 * ebenso. null, wenn es zu viele oder zu lange Zeilen sind.
 */
export function parseBackupIgnore(text: string): string[] | null {
  const lines: string[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line === "" || line.startsWith("#") || lines.includes(line)) {
      continue;
    }
    // eslint-disable-next-line no-control-regex
    if (line.length > BACKUP_IGNORE_LINE_MAX_LENGTH || /[\u0000-\u001f]/.test(line)) {
      return null;
    }
    lines.push(line);
  }
  return lines.length > BACKUP_IGNORE_MAX_LINES ? null : lines;
}

/** Gesperrte Backups lassen sich weder löschen noch rotieren. Rotation: das älteste freie, erfolgreiche. */
export function oldestRotatable(backups: readonly RetentionCandidate[]): string | null {
  const candidates = backups
    .filter((backup) => backup.successful && !backup.locked)
    .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
  return candidates[0]?.id ?? null;
}
