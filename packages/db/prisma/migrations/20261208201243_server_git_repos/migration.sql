-- CreateTable
CREATE TABLE `ServerGitRepo` (
    `id` VARCHAR(32) NOT NULL,
    `serverId` VARCHAR(32) NOT NULL,
    `repository` VARCHAR(141) NOT NULL,
    `branch` VARCHAR(255) NOT NULL DEFAULT '',
    `path` VARCHAR(255) NOT NULL,
    `token` TEXT NULL,
    `clean` BOOLEAN NOT NULL DEFAULT false,
    `lastCommit` VARCHAR(40) NULL,
    `lastSyncedAt` DATETIME(3) NULL,
    `lastError` TEXT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    INDEX `ServerGitRepo_serverId_idx`(`serverId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `ServerGitRepo` ADD CONSTRAINT `ServerGitRepo_serverId_fkey` FOREIGN KEY (`serverId`) REFERENCES `Server`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
