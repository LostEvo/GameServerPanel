-- AlterTable
ALTER TABLE `Node` ADD COLUMN `offlineSince` DATETIME(3) NULL;

-- AlterTable
ALTER TABLE `NotificationTarget` ADD COLUMN `createdById` VARCHAR(32) NULL,
    ADD COLUMN `lastError` TEXT NULL,
    ADD COLUMN `lastSentAt` DATETIME(3) NULL,
    ADD COLUMN `locale` VARCHAR(5) NOT NULL DEFAULT 'de';

-- CreateTable
CREATE TABLE `NotificationDelivery` (
    `id` VARCHAR(32) NOT NULL,
    `targetId` VARCHAR(32) NOT NULL,
    `event` VARCHAR(64) NOT NULL,
    `data` JSON NOT NULL,
    `status` ENUM('PENDING', 'SENT', 'FAILED') NOT NULL DEFAULT 'PENDING',
    `attempts` INTEGER NOT NULL DEFAULT 0,
    `nextAttemptAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `lockedUntil` DATETIME(3) NULL,
    `error` TEXT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `sentAt` DATETIME(3) NULL,

    INDEX `NotificationDelivery_status_nextAttemptAt_idx`(`status`, `nextAttemptAt`),
    INDEX `NotificationDelivery_targetId_status_idx`(`targetId`, `status`),
    INDEX `NotificationDelivery_createdAt_idx`(`createdAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `NotificationTarget` ADD CONSTRAINT `NotificationTarget_createdById_fkey` FOREIGN KEY (`createdById`) REFERENCES `User`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `NotificationDelivery` ADD CONSTRAINT `NotificationDelivery_targetId_fkey` FOREIGN KEY (`targetId`) REFERENCES `NotificationTarget`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
