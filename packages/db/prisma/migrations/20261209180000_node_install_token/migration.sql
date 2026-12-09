-- AlterTable
ALTER TABLE `Node` ADD COLUMN `installTokenExpiresAt` DATETIME(3) NULL,
    ADD COLUMN `installTokenHash` CHAR(64) NULL;

-- CreateIndex
CREATE UNIQUE INDEX `Node_installTokenHash_key` ON `Node`(`installTokenHash`);
