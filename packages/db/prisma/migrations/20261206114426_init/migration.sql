-- CreateTable
CREATE TABLE `User` (
    `id` VARCHAR(32) NOT NULL,
    `email` VARCHAR(191) NOT NULL,
    `emailVerifiedAt` DATETIME(3) NULL,
    `username` VARCHAR(32) NOT NULL,
    `displayName` VARCHAR(64) NULL,
    `image` VARCHAR(512) NULL,
    `passwordHash` VARCHAR(255) NULL,
    `passwordChangedAt` DATETIME(3) NULL,
    `locale` VARCHAR(8) NOT NULL DEFAULT 'de',
    `rootAdmin` BOOLEAN NOT NULL DEFAULT false,
    `adminRoleId` VARCHAR(32) NULL,
    `totpSecret` TEXT NULL,
    `totpEnabledAt` DATETIME(3) NULL,
    `suspended` BOOLEAN NOT NULL DEFAULT false,
    `lastLoginAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `User_email_key`(`email`),
    UNIQUE INDEX `User_username_key`(`username`),
    INDEX `User_adminRoleId_idx`(`adminRoleId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `UserQuota` (
    `userId` VARCHAR(32) NOT NULL,
    `servers` INTEGER NOT NULL DEFAULT 0,
    `memory` INTEGER NOT NULL DEFAULT 0,
    `disk` INTEGER NOT NULL DEFAULT 0,
    `cpu` INTEGER NOT NULL DEFAULT 0,
    `databases` INTEGER NOT NULL DEFAULT 0,
    `backups` INTEGER NOT NULL DEFAULT 0,
    `allocations` INTEGER NOT NULL DEFAULT 1,
    `allowedEggIds` JSON NOT NULL,
    `allowedLocationIds` JSON NOT NULL,

    PRIMARY KEY (`userId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `Account` (
    `id` VARCHAR(32) NOT NULL,
    `userId` VARCHAR(32) NOT NULL,
    `type` VARCHAR(32) NOT NULL,
    `provider` VARCHAR(32) NOT NULL,
    `providerAccountId` VARCHAR(191) NOT NULL,
    `providerUsername` VARCHAR(191) NULL,
    `refreshToken` TEXT NULL,
    `accessToken` TEXT NULL,
    `expiresAt` INTEGER NULL,
    `tokenType` VARCHAR(32) NULL,
    `scope` VARCHAR(512) NULL,
    `idToken` TEXT NULL,
    `sessionState` VARCHAR(255) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `Account_userId_idx`(`userId`),
    UNIQUE INDEX `Account_provider_providerAccountId_key`(`provider`, `providerAccountId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `Session` (
    `id` VARCHAR(32) NOT NULL,
    `tokenHash` CHAR(64) NOT NULL,
    `userId` VARCHAR(32) NOT NULL,
    `expiresAt` DATETIME(3) NOT NULL,
    `ip` VARCHAR(45) NULL,
    `userAgent` VARCHAR(512) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `lastActiveAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `Session_tokenHash_key`(`tokenHash`),
    INDEX `Session_userId_idx`(`userId`),
    INDEX `Session_expiresAt_idx`(`expiresAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `UserToken` (
    `id` VARCHAR(32) NOT NULL,
    `userId` VARCHAR(32) NOT NULL,
    `type` ENUM('EMAIL_VERIFY', 'PASSWORD_RESET', 'EMAIL_CHANGE', 'TWO_FACTOR_CHALLENGE') NOT NULL,
    `tokenHash` CHAR(64) NOT NULL,
    `payload` JSON NULL,
    `expiresAt` DATETIME(3) NOT NULL,
    `usedAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `UserToken_tokenHash_key`(`tokenHash`),
    INDEX `UserToken_userId_type_idx`(`userId`, `type`),
    INDEX `UserToken_expiresAt_idx`(`expiresAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `RecoveryCode` (
    `id` VARCHAR(32) NOT NULL,
    `userId` VARCHAR(32) NOT NULL,
    `codeHash` CHAR(64) NOT NULL,
    `usedAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `RecoveryCode_userId_codeHash_key`(`userId`, `codeHash`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `AdminRole` (
    `id` VARCHAR(32) NOT NULL,
    `name` VARCHAR(64) NOT NULL,
    `description` VARCHAR(255) NULL,
    `permissions` JSON NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `AdminRole_name_key`(`name`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `ApiKey` (
    `id` VARCHAR(32) NOT NULL,
    `userId` VARCHAR(32) NOT NULL,
    `name` VARCHAR(64) NOT NULL,
    `prefix` VARCHAR(16) NOT NULL,
    `keyHash` CHAR(64) NOT NULL,
    `scopes` JSON NOT NULL,
    `allowedIps` JSON NOT NULL,
    `lastUsedAt` DATETIME(3) NULL,
    `expiresAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `ApiKey_prefix_key`(`prefix`),
    INDEX `ApiKey_userId_idx`(`userId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `SshKey` (
    `id` VARCHAR(32) NOT NULL,
    `userId` VARCHAR(32) NOT NULL,
    `name` VARCHAR(64) NOT NULL,
    `fingerprint` VARCHAR(128) NOT NULL,
    `publicKey` TEXT NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `SshKey_userId_fingerprint_key`(`userId`, `fingerprint`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `Invite` (
    `id` VARCHAR(32) NOT NULL,
    `codeHash` CHAR(64) NOT NULL,
    `email` VARCHAR(191) NULL,
    `createdById` VARCHAR(32) NULL,
    `usedById` VARCHAR(32) NULL,
    `expiresAt` DATETIME(3) NOT NULL,
    `usedAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `Invite_codeHash_key`(`codeHash`),
    UNIQUE INDEX `Invite_usedById_key`(`usedById`),
    INDEX `Invite_expiresAt_idx`(`expiresAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `Setting` (
    `key` VARCHAR(64) NOT NULL,
    `value` JSON NOT NULL,
    `updatedAt` DATETIME(3) NOT NULL,

    PRIMARY KEY (`key`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `Location` (
    `id` VARCHAR(32) NOT NULL,
    `short` VARCHAR(32) NOT NULL,
    `description` VARCHAR(255) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `Location_short_key`(`short`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `Node` (
    `id` VARCHAR(32) NOT NULL,
    `uuid` CHAR(36) NOT NULL,
    `name` VARCHAR(64) NOT NULL,
    `description` VARCHAR(255) NULL,
    `locationId` VARCHAR(32) NOT NULL,
    `public` BOOLEAN NOT NULL DEFAULT true,
    `fqdn` VARCHAR(191) NOT NULL,
    `scheme` ENUM('https', 'http') NOT NULL DEFAULT 'https',
    `behindProxy` BOOLEAN NOT NULL DEFAULT false,
    `daemonPort` INTEGER NOT NULL DEFAULT 8443,
    `sftpPort` INTEGER NOT NULL DEFAULT 2022,
    `memory` INTEGER NOT NULL,
    `memoryOverallocate` INTEGER NOT NULL DEFAULT 0,
    `disk` INTEGER NOT NULL,
    `diskOverallocate` INTEGER NOT NULL DEFAULT 0,
    `uploadSizeMb` INTEGER NOT NULL DEFAULT 5120,
    `tokenId` VARCHAR(16) NOT NULL,
    `token` TEXT NOT NULL,
    `maintenance` BOOLEAN NOT NULL DEFAULT false,
    `daemonVersion` VARCHAR(32) NULL,
    `lastSeenAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `Node_uuid_key`(`uuid`),
    UNIQUE INDEX `Node_tokenId_key`(`tokenId`),
    INDEX `Node_locationId_idx`(`locationId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `Allocation` (
    `id` VARCHAR(32) NOT NULL,
    `nodeId` VARCHAR(32) NOT NULL,
    `ip` VARCHAR(45) NOT NULL,
    `ipAlias` VARCHAR(191) NULL,
    `port` INTEGER NOT NULL,
    `serverId` VARCHAR(32) NULL,
    `notes` VARCHAR(255) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `Allocation_serverId_idx`(`serverId`),
    UNIQUE INDEX `Allocation_nodeId_ip_port_key`(`nodeId`, `ip`, `port`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `NodeMetric` (
    `id` BIGINT NOT NULL AUTO_INCREMENT,
    `nodeId` VARCHAR(32) NOT NULL,
    `ts` DATETIME(3) NOT NULL,
    `resolution` ENUM('RAW', 'MINUTE', 'QUARTER') NOT NULL,
    `cpu` DOUBLE NOT NULL,
    `memUsed` BIGINT NOT NULL,
    `memTotal` BIGINT NOT NULL,
    `diskUsed` BIGINT NOT NULL,
    `diskTotal` BIGINT NOT NULL,
    `netRx` BIGINT NOT NULL,
    `netTx` BIGINT NOT NULL,

    INDEX `NodeMetric_resolution_ts_idx`(`resolution`, `ts`),
    UNIQUE INDEX `NodeMetric_nodeId_resolution_ts_key`(`nodeId`, `resolution`, `ts`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `Nest` (
    `id` VARCHAR(32) NOT NULL,
    `uuid` CHAR(36) NOT NULL,
    `name` VARCHAR(64) NOT NULL,
    `description` TEXT NULL,
    `author` VARCHAR(191) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `Nest_uuid_key`(`uuid`),
    UNIQUE INDEX `Nest_name_key`(`name`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `Egg` (
    `id` VARCHAR(32) NOT NULL,
    `uuid` CHAR(36) NOT NULL,
    `nestId` VARCHAR(32) NOT NULL,
    `name` VARCHAR(64) NOT NULL,
    `description` TEXT NULL,
    `author` VARCHAR(191) NOT NULL,
    `features` JSON NOT NULL,
    `dockerImages` JSON NOT NULL,
    `fileDenylist` JSON NOT NULL,
    `startup` TEXT NOT NULL,
    `stopCommand` VARCHAR(191) NOT NULL,
    `configFiles` JSON NOT NULL,
    `startupDetection` JSON NOT NULL,
    `configLogs` JSON NOT NULL,
    `installScript` LONGTEXT NOT NULL,
    `installContainer` VARCHAR(191) NOT NULL,
    `installEntrypoint` VARCHAR(64) NOT NULL DEFAULT 'bash',
    `forceOutgoingIp` BOOLEAN NOT NULL DEFAULT false,
    `updateUrl` VARCHAR(512) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `Egg_uuid_key`(`uuid`),
    UNIQUE INDEX `Egg_nestId_name_key`(`nestId`, `name`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `EggVariable` (
    `id` VARCHAR(32) NOT NULL,
    `eggId` VARCHAR(32) NOT NULL,
    `name` VARCHAR(191) NOT NULL,
    `description` TEXT NULL,
    `envName` VARCHAR(191) NOT NULL,
    `defaultValue` TEXT NOT NULL,
    `userViewable` BOOLEAN NOT NULL DEFAULT true,
    `userEditable` BOOLEAN NOT NULL DEFAULT true,
    `rules` TEXT NOT NULL,
    `sort` INTEGER NOT NULL DEFAULT 0,

    UNIQUE INDEX `EggVariable_eggId_envName_key`(`eggId`, `envName`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `Server` (
    `id` VARCHAR(32) NOT NULL,
    `uuid` CHAR(36) NOT NULL,
    `shortId` CHAR(8) NOT NULL,
    `externalId` VARCHAR(191) NULL,
    `name` VARCHAR(191) NOT NULL,
    `description` TEXT NULL,
    `ownerId` VARCHAR(32) NOT NULL,
    `nodeId` VARCHAR(32) NOT NULL,
    `eggId` VARCHAR(32) NOT NULL,
    `allocationId` VARCHAR(32) NOT NULL,
    `image` VARCHAR(191) NOT NULL,
    `startup` TEXT NOT NULL,
    `status` ENUM('installing', 'install_failed', 'reinstall_failed', 'suspended', 'restoring', 'transferring', 'importing') NULL,
    `memory` INTEGER NOT NULL,
    `swap` INTEGER NOT NULL DEFAULT 0,
    `disk` INTEGER NOT NULL,
    `io` INTEGER NOT NULL DEFAULT 500,
    `cpu` INTEGER NOT NULL,
    `threads` VARCHAR(64) NULL,
    `oomKiller` BOOLEAN NOT NULL DEFAULT true,
    `databaseLimit` INTEGER NOT NULL DEFAULT 0,
    `allocationLimit` INTEGER NOT NULL DEFAULT 0,
    `backupLimit` INTEGER NOT NULL DEFAULT 0,
    `crashRestartEnabled` BOOLEAN NOT NULL DEFAULT true,
    `crashRestartMax` INTEGER NOT NULL DEFAULT 3,
    `logRetentionDays` INTEGER NOT NULL DEFAULT 14,
    `importedFrom` VARCHAR(64) NULL,
    `installedAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `Server_uuid_key`(`uuid`),
    UNIQUE INDEX `Server_shortId_key`(`shortId`),
    UNIQUE INDEX `Server_externalId_key`(`externalId`),
    UNIQUE INDEX `Server_allocationId_key`(`allocationId`),
    INDEX `Server_ownerId_idx`(`ownerId`),
    INDEX `Server_nodeId_idx`(`nodeId`),
    INDEX `Server_eggId_idx`(`eggId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `ServerVariable` (
    `id` VARCHAR(32) NOT NULL,
    `serverId` VARCHAR(32) NOT NULL,
    `variableId` VARCHAR(32) NOT NULL,
    `value` TEXT NOT NULL,

    INDEX `ServerVariable_variableId_idx`(`variableId`),
    UNIQUE INDEX `ServerVariable_serverId_variableId_key`(`serverId`, `variableId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `Subuser` (
    `id` VARCHAR(32) NOT NULL,
    `serverId` VARCHAR(32) NOT NULL,
    `userId` VARCHAR(32) NOT NULL,
    `permissions` JSON NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    INDEX `Subuser_userId_idx`(`userId`),
    UNIQUE INDEX `Subuser_serverId_userId_key`(`serverId`, `userId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `ServerMetric` (
    `id` BIGINT NOT NULL AUTO_INCREMENT,
    `serverId` VARCHAR(32) NOT NULL,
    `ts` DATETIME(3) NOT NULL,
    `resolution` ENUM('RAW', 'MINUTE', 'QUARTER') NOT NULL,
    `cpu` DOUBLE NOT NULL,
    `memUsed` BIGINT NOT NULL,
    `diskUsed` BIGINT NOT NULL,
    `netRx` BIGINT NOT NULL,
    `netTx` BIGINT NOT NULL,

    INDEX `ServerMetric_resolution_ts_idx`(`resolution`, `ts`),
    UNIQUE INDEX `ServerMetric_serverId_resolution_ts_key`(`serverId`, `resolution`, `ts`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `ActivityLog` (
    `id` BIGINT NOT NULL AUTO_INCREMENT,
    `event` VARCHAR(64) NOT NULL,
    `actorId` VARCHAR(32) NULL,
    `apiKeyId` VARCHAR(32) NULL,
    `serverId` VARCHAR(32) NULL,
    `nodeId` VARCHAR(32) NULL,
    `ip` VARCHAR(45) NULL,
    `properties` JSON NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `ActivityLog_serverId_createdAt_idx`(`serverId`, `createdAt`),
    INDEX `ActivityLog_actorId_createdAt_idx`(`actorId`, `createdAt`),
    INDEX `ActivityLog_event_createdAt_idx`(`event`, `createdAt`),
    INDEX `ActivityLog_createdAt_idx`(`createdAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `BackupTarget` (
    `id` VARCHAR(32) NOT NULL,
    `name` VARCHAR(64) NOT NULL,
    `type` ENUM('LOCAL', 'S3', 'ONEDRIVE', 'GDRIVE', 'DROPBOX', 'SFTP') NOT NULL,
    `config` TEXT NOT NULL,
    `isDefault` BOOLEAN NOT NULL DEFAULT false,
    `retentionCount` INTEGER NULL,
    `retentionDays` INTEGER NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `BackupTarget_name_key`(`name`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `Backup` (
    `id` VARCHAR(32) NOT NULL,
    `uuid` CHAR(36) NOT NULL,
    `serverId` VARCHAR(32) NOT NULL,
    `targetId` VARCHAR(32) NULL,
    `name` VARCHAR(191) NOT NULL,
    `ignoredFiles` JSON NOT NULL,
    `checksum` VARCHAR(128) NULL,
    `bytes` BIGINT NOT NULL DEFAULT 0,
    `locked` BOOLEAN NOT NULL DEFAULT false,
    `isSuccessful` BOOLEAN NOT NULL DEFAULT false,
    `completedAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `Backup_uuid_key`(`uuid`),
    INDEX `Backup_serverId_createdAt_idx`(`serverId`, `createdAt`),
    INDEX `Backup_targetId_idx`(`targetId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `Schedule` (
    `id` VARCHAR(32) NOT NULL,
    `serverId` VARCHAR(32) NOT NULL,
    `name` VARCHAR(191) NOT NULL,
    `cronMinute` VARCHAR(64) NOT NULL DEFAULT '*',
    `cronHour` VARCHAR(64) NOT NULL DEFAULT '*',
    `cronDayOfMonth` VARCHAR(64) NOT NULL DEFAULT '*',
    `cronMonth` VARCHAR(64) NOT NULL DEFAULT '*',
    `cronDayOfWeek` VARCHAR(64) NOT NULL DEFAULT '*',
    `enabled` BOOLEAN NOT NULL DEFAULT true,
    `onlyWhenOnline` BOOLEAN NOT NULL DEFAULT false,
    `isProcessing` BOOLEAN NOT NULL DEFAULT false,
    `lastRunAt` DATETIME(3) NULL,
    `nextRunAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    INDEX `Schedule_serverId_idx`(`serverId`),
    INDEX `Schedule_enabled_nextRunAt_idx`(`enabled`, `nextRunAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `Task` (
    `id` VARCHAR(32) NOT NULL,
    `scheduleId` VARCHAR(32) NOT NULL,
    `sequence` INTEGER NOT NULL,
    `action` ENUM('COMMAND', 'POWER', 'BACKUP') NOT NULL,
    `payload` TEXT NOT NULL,
    `timeOffset` INTEGER NOT NULL DEFAULT 0,
    `continueOnFailure` BOOLEAN NOT NULL DEFAULT false,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `Task_scheduleId_sequence_key`(`scheduleId`, `sequence`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `DatabaseHost` (
    `id` VARCHAR(32) NOT NULL,
    `name` VARCHAR(64) NOT NULL,
    `host` VARCHAR(191) NOT NULL,
    `port` INTEGER NOT NULL DEFAULT 3306,
    `username` VARCHAR(64) NOT NULL,
    `password` TEXT NOT NULL,
    `maxDatabases` INTEGER NULL,
    `nodeId` VARCHAR(32) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `DatabaseHost_name_key`(`name`),
    INDEX `DatabaseHost_nodeId_idx`(`nodeId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `ServerDatabase` (
    `id` VARCHAR(32) NOT NULL,
    `serverId` VARCHAR(32) NOT NULL,
    `hostId` VARCHAR(32) NOT NULL,
    `database` VARCHAR(64) NOT NULL,
    `username` VARCHAR(32) NOT NULL,
    `password` TEXT NOT NULL,
    `remote` VARCHAR(191) NOT NULL DEFAULT '%',
    `maxConnections` INTEGER NOT NULL DEFAULT 0,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    INDEX `ServerDatabase_serverId_idx`(`serverId`),
    UNIQUE INDEX `ServerDatabase_hostId_database_key`(`hostId`, `database`),
    UNIQUE INDEX `ServerDatabase_hostId_username_key`(`hostId`, `username`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `ServerTransfer` (
    `id` VARCHAR(32) NOT NULL,
    `serverId` VARCHAR(32) NOT NULL,
    `oldNodeId` VARCHAR(32) NOT NULL,
    `newNodeId` VARCHAR(32) NOT NULL,
    `oldAllocationId` VARCHAR(32) NOT NULL,
    `newAllocationId` VARCHAR(32) NOT NULL,
    `oldAdditionalIds` JSON NOT NULL,
    `newAdditionalIds` JSON NOT NULL,
    `status` ENUM('PENDING', 'RUNNING', 'SUCCESS', 'FAILED') NOT NULL DEFAULT 'PENDING',
    `error` TEXT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `finishedAt` DATETIME(3) NULL,

    INDEX `ServerTransfer_serverId_idx`(`serverId`),
    INDEX `ServerTransfer_oldNodeId_idx`(`oldNodeId`),
    INDEX `ServerTransfer_newNodeId_idx`(`newNodeId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `NotificationTarget` (
    `id` VARCHAR(32) NOT NULL,
    `serverId` VARCHAR(32) NULL,
    `name` VARCHAR(64) NOT NULL,
    `webhookUrl` TEXT NOT NULL,
    `events` JSON NOT NULL,
    `enabled` BOOLEAN NOT NULL DEFAULT true,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    INDEX `NotificationTarget_serverId_idx`(`serverId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `Plan` (
    `id` VARCHAR(32) NOT NULL,
    `name` VARCHAR(64) NOT NULL,
    `description` TEXT NULL,
    `priceCents` INTEGER NOT NULL,
    `currency` CHAR(3) NOT NULL DEFAULT 'EUR',
    `interval` ENUM('MONTH', 'QUARTER', 'YEAR') NOT NULL DEFAULT 'MONTH',
    `eggId` VARCHAR(32) NULL,
    `locationId` VARCHAR(32) NULL,
    `memory` INTEGER NOT NULL,
    `disk` INTEGER NOT NULL,
    `cpu` INTEGER NOT NULL,
    `databases` INTEGER NOT NULL DEFAULT 0,
    `backups` INTEGER NOT NULL DEFAULT 0,
    `allocations` INTEGER NOT NULL DEFAULT 1,
    `active` BOOLEAN NOT NULL DEFAULT true,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `Plan_name_key`(`name`),
    INDEX `Plan_eggId_idx`(`eggId`),
    INDEX `Plan_locationId_idx`(`locationId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `Subscription` (
    `id` VARCHAR(32) NOT NULL,
    `userId` VARCHAR(32) NOT NULL,
    `planId` VARCHAR(32) NOT NULL,
    `serverId` VARCHAR(32) NULL,
    `status` ENUM('PENDING', 'ACTIVE', 'PAST_DUE', 'CANCELED', 'EXPIRED') NOT NULL DEFAULT 'PENDING',
    `provider` ENUM('STRIPE', 'PAYPAL', 'MANUAL') NOT NULL,
    `providerRef` VARCHAR(191) NULL,
    `currentPeriodEnd` DATETIME(3) NULL,
    `cancelAtPeriodEnd` BOOLEAN NOT NULL DEFAULT false,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `Subscription_serverId_key`(`serverId`),
    UNIQUE INDEX `Subscription_providerRef_key`(`providerRef`),
    INDEX `Subscription_userId_idx`(`userId`),
    INDEX `Subscription_planId_idx`(`planId`),
    INDEX `Subscription_status_currentPeriodEnd_idx`(`status`, `currentPeriodEnd`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `Payment` (
    `id` VARCHAR(32) NOT NULL,
    `subscriptionId` VARCHAR(32) NOT NULL,
    `provider` ENUM('STRIPE', 'PAYPAL', 'MANUAL') NOT NULL,
    `providerRef` VARCHAR(191) NOT NULL,
    `amountCents` INTEGER NOT NULL,
    `currency` CHAR(3) NOT NULL,
    `status` ENUM('PENDING', 'PAID', 'FAILED', 'REFUNDED') NOT NULL DEFAULT 'PENDING',
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `Payment_providerRef_key`(`providerRef`),
    INDEX `Payment_subscriptionId_idx`(`subscriptionId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `ImportRun` (
    `id` VARCHAR(32) NOT NULL,
    `source` VARCHAR(32) NOT NULL,
    `sourceUrl` VARCHAR(512) NOT NULL,
    `status` ENUM('PREVIEW', 'RUNNING', 'COMPLETED', 'FAILED') NOT NULL DEFAULT 'PREVIEW',
    `mapping` JSON NOT NULL,
    `report` JSON NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `User` ADD CONSTRAINT `User_adminRoleId_fkey` FOREIGN KEY (`adminRoleId`) REFERENCES `AdminRole`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `UserQuota` ADD CONSTRAINT `UserQuota_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `User`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `Account` ADD CONSTRAINT `Account_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `User`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `Session` ADD CONSTRAINT `Session_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `User`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `UserToken` ADD CONSTRAINT `UserToken_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `User`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `RecoveryCode` ADD CONSTRAINT `RecoveryCode_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `User`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `ApiKey` ADD CONSTRAINT `ApiKey_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `User`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `SshKey` ADD CONSTRAINT `SshKey_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `User`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `Invite` ADD CONSTRAINT `Invite_createdById_fkey` FOREIGN KEY (`createdById`) REFERENCES `User`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `Invite` ADD CONSTRAINT `Invite_usedById_fkey` FOREIGN KEY (`usedById`) REFERENCES `User`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `Node` ADD CONSTRAINT `Node_locationId_fkey` FOREIGN KEY (`locationId`) REFERENCES `Location`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `Allocation` ADD CONSTRAINT `Allocation_nodeId_fkey` FOREIGN KEY (`nodeId`) REFERENCES `Node`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `Allocation` ADD CONSTRAINT `Allocation_serverId_fkey` FOREIGN KEY (`serverId`) REFERENCES `Server`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `NodeMetric` ADD CONSTRAINT `NodeMetric_nodeId_fkey` FOREIGN KEY (`nodeId`) REFERENCES `Node`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `Egg` ADD CONSTRAINT `Egg_nestId_fkey` FOREIGN KEY (`nestId`) REFERENCES `Nest`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `EggVariable` ADD CONSTRAINT `EggVariable_eggId_fkey` FOREIGN KEY (`eggId`) REFERENCES `Egg`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `Server` ADD CONSTRAINT `Server_ownerId_fkey` FOREIGN KEY (`ownerId`) REFERENCES `User`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `Server` ADD CONSTRAINT `Server_nodeId_fkey` FOREIGN KEY (`nodeId`) REFERENCES `Node`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `Server` ADD CONSTRAINT `Server_eggId_fkey` FOREIGN KEY (`eggId`) REFERENCES `Egg`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `Server` ADD CONSTRAINT `Server_allocationId_fkey` FOREIGN KEY (`allocationId`) REFERENCES `Allocation`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `ServerVariable` ADD CONSTRAINT `ServerVariable_serverId_fkey` FOREIGN KEY (`serverId`) REFERENCES `Server`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `ServerVariable` ADD CONSTRAINT `ServerVariable_variableId_fkey` FOREIGN KEY (`variableId`) REFERENCES `EggVariable`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `Subuser` ADD CONSTRAINT `Subuser_serverId_fkey` FOREIGN KEY (`serverId`) REFERENCES `Server`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `Subuser` ADD CONSTRAINT `Subuser_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `User`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `ServerMetric` ADD CONSTRAINT `ServerMetric_serverId_fkey` FOREIGN KEY (`serverId`) REFERENCES `Server`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `ActivityLog` ADD CONSTRAINT `ActivityLog_actorId_fkey` FOREIGN KEY (`actorId`) REFERENCES `User`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `ActivityLog` ADD CONSTRAINT `ActivityLog_apiKeyId_fkey` FOREIGN KEY (`apiKeyId`) REFERENCES `ApiKey`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `ActivityLog` ADD CONSTRAINT `ActivityLog_serverId_fkey` FOREIGN KEY (`serverId`) REFERENCES `Server`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `Backup` ADD CONSTRAINT `Backup_serverId_fkey` FOREIGN KEY (`serverId`) REFERENCES `Server`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `Backup` ADD CONSTRAINT `Backup_targetId_fkey` FOREIGN KEY (`targetId`) REFERENCES `BackupTarget`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `Schedule` ADD CONSTRAINT `Schedule_serverId_fkey` FOREIGN KEY (`serverId`) REFERENCES `Server`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `Task` ADD CONSTRAINT `Task_scheduleId_fkey` FOREIGN KEY (`scheduleId`) REFERENCES `Schedule`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `DatabaseHost` ADD CONSTRAINT `DatabaseHost_nodeId_fkey` FOREIGN KEY (`nodeId`) REFERENCES `Node`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `ServerDatabase` ADD CONSTRAINT `ServerDatabase_serverId_fkey` FOREIGN KEY (`serverId`) REFERENCES `Server`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `ServerDatabase` ADD CONSTRAINT `ServerDatabase_hostId_fkey` FOREIGN KEY (`hostId`) REFERENCES `DatabaseHost`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `ServerTransfer` ADD CONSTRAINT `ServerTransfer_serverId_fkey` FOREIGN KEY (`serverId`) REFERENCES `Server`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `ServerTransfer` ADD CONSTRAINT `ServerTransfer_oldNodeId_fkey` FOREIGN KEY (`oldNodeId`) REFERENCES `Node`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `ServerTransfer` ADD CONSTRAINT `ServerTransfer_newNodeId_fkey` FOREIGN KEY (`newNodeId`) REFERENCES `Node`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `NotificationTarget` ADD CONSTRAINT `NotificationTarget_serverId_fkey` FOREIGN KEY (`serverId`) REFERENCES `Server`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `Plan` ADD CONSTRAINT `Plan_eggId_fkey` FOREIGN KEY (`eggId`) REFERENCES `Egg`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `Plan` ADD CONSTRAINT `Plan_locationId_fkey` FOREIGN KEY (`locationId`) REFERENCES `Location`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `Subscription` ADD CONSTRAINT `Subscription_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `User`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `Subscription` ADD CONSTRAINT `Subscription_planId_fkey` FOREIGN KEY (`planId`) REFERENCES `Plan`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `Subscription` ADD CONSTRAINT `Subscription_serverId_fkey` FOREIGN KEY (`serverId`) REFERENCES `Server`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `Payment` ADD CONSTRAINT `Payment_subscriptionId_fkey` FOREIGN KEY (`subscriptionId`) REFERENCES `Subscription`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
