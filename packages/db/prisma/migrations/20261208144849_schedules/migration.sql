-- AlterTable
ALTER TABLE `Schedule` ADD COLUMN `lastRunError` VARCHAR(500) NULL,
    ADD COLUMN `lastRunStatus` VARCHAR(16) NULL,
    ADD COLUMN `processingAt` DATETIME(3) NULL,
    ADD COLUMN `runRequestedAt` DATETIME(3) NULL;
