-- AlterTable
ALTER TABLE `Backup` ADD COLUMN `error` VARCHAR(500) NULL,
    ADD COLUMN `restoringAt` DATETIME(3) NULL;

-- Lokales Standardziel: Backups liegen auf der Node unter /var/lib/gsp/backups. Es hat keine
-- Zugangsdaten, deshalb ist die Konfiguration leer statt verschlüsselt.
INSERT INTO `BackupTarget` (`id`, `name`, `type`, `config`, `isDefault`, `retentionCount`, `retentionDays`, `createdAt`, `updatedAt`)
SELECT 'local', 'Lokal (Node)', 'LOCAL', '', true, NULL, NULL, CURRENT_TIMESTAMP(3), CURRENT_TIMESTAMP(3)
WHERE NOT EXISTS (SELECT 1 FROM `BackupTarget`);
