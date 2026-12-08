import { parseBackupTargetConfig, type BackupTargetConfig } from "../backups/targets";
import { decryptSecret, encryptSecret } from "./crypto";

/**
 * Liest die gespeicherte Konfiguration eines Backup-Ziels (Datenbanktyp groß geschrieben). Das lokale Ziel
 * hat keine Zugangsdaten und wird leer statt verschlüsselt gespeichert; null bei unlesbaren Daten (z. B. nach
 * einem Wechsel von APP_KEY).
 */
export function decodeBackupTargetConfig(
  target: { type: string; config: string },
  appKey: Buffer,
): BackupTargetConfig | null {
  if (target.type === "LOCAL") {
    return { type: "local" };
  }
  try {
    return parseBackupTargetConfig(JSON.parse(decryptSecret(target.config, appKey)));
  } catch {
    return null;
  }
}

export function encodeBackupTargetConfig(config: BackupTargetConfig, appKey: Buffer): string {
  return config.type === "local" ? "" : encryptSecret(JSON.stringify(config), appKey);
}
