/*
  Warnings:

  - Added the required column `backupIds` to the `ServerTransfer` table without a default value. This is not possible if the table is not empty.

*/
-- AlterTable
ALTER TABLE `ServerTransfer` ADD COLUMN `actorId` VARCHAR(32) NULL,
    ADD COLUMN `backupIds` JSON NOT NULL,
    ADD COLUMN `cleanedAt` DATETIME(3) NULL,
    ADD COLUMN `suspended` BOOLEAN NOT NULL DEFAULT false;

-- CreateIndex
CREATE INDEX `ServerTransfer_serverId_createdAt_idx` ON `ServerTransfer`(`serverId`, `createdAt`);

-- CreateIndex
CREATE INDEX `ServerTransfer_status_idx` ON `ServerTransfer`(`status`);
