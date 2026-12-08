-- AlterTable
ALTER TABLE `Node` ADD COLUMN `daemonUpdateError` TEXT NULL,
    ADD COLUMN `daemonUpdateRequestedAt` DATETIME(3) NULL,
    ADD COLUMN `daemonUpdateVersion` VARCHAR(64) NULL;
