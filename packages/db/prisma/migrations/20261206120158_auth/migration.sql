-- AlterTable
ALTER TABLE `Session` ADD COLUMN `mfaPending` BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE `User` ADD COLUMN `totpLastUsedStep` INTEGER NULL;
