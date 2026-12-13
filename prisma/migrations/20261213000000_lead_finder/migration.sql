-- AlterTable
ALTER TABLE `org_settings` ADD COLUMN `outreachFrom` VARCHAR(254) NULL;

-- CreateTable
CREATE TABLE `scout_lead` (
    `id` VARCHAR(191) NOT NULL,
    `kind` ENUM('SHOP', 'POST') NOT NULL,
    `stage` ENUM('FOUND', 'CHECKED', 'ASSESSED', 'APPROVED', 'REJECTED', 'CONTACTED', 'EXPIRED') NOT NULL DEFAULT 'FOUND',
    `sourceKey` CHAR(64) NOT NULL,
    `name` VARCHAR(200) NOT NULL,
    `category` VARCHAR(80) NOT NULL,
    `address` VARCHAR(500) NULL,
    `country` CHAR(2) NULL,
    `url` TEXT NULL,
    `website` TEXT NULL,
    `domain` VARCHAR(255) NULL,
    `confidence` DOUBLE NOT NULL DEFAULT 0,
    `author` VARCHAR(120) NULL,
    `text` TEXT NULL,
    `postedAt` DATETIME(3) NULL,
    `source` VARCHAR(120) NOT NULL,
    `foundAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `checkedAt` DATETIME(3) NULL,
    `verdict` ENUM('CONTACT', 'SKIP', 'UNSURE') NULL,
    `need` INTEGER NULL,
    `fit` INTEGER NULL,
    `proof` INTEGER NULL,
    `reachable` INTEGER NULL,
    `score` INTEGER NULL,
    `problem` VARCHAR(500) NULL,
    `service` VARCHAR(200) NULL,
    `evidence` JSON NULL,
    `subject` VARCHAR(255) NULL,
    `body` TEXT NULL,
    `assessedAt` DATETIME(3) NULL,
    `decidedAt` DATETIME(3) NULL,
    `rejectReason` VARCHAR(120) NULL,
    `sentAt` DATETIME(3) NULL,
    `sentTo` VARCHAR(254) NULL,

    UNIQUE INDEX `scout_lead_sourceKey_key`(`sourceKey`),
    INDEX `scout_lead_stage_score_idx`(`stage`, `score`),
    INDEX `scout_lead_sentAt_idx`(`sentAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `scout_contact` (
    `id` VARCHAR(191) NOT NULL,
    `leadId` VARCHAR(191) NOT NULL,
    `kind` ENUM('EMAIL', 'PHONE') NOT NULL,
    `value` VARCHAR(254) NOT NULL,
    `source` VARCHAR(255) NOT NULL,

    INDEX `scout_contact_kind_value_idx`(`kind`, `value`),
    UNIQUE INDEX `scout_contact_leadId_kind_value_key`(`leadId`, `kind`, `value`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `scout_page` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `leadId` VARCHAR(191) NOT NULL,
    `kind` ENUM('RECORD', 'SEARCH', 'SITE') NOT NULL,
    `url` TEXT NOT NULL,
    `text` MEDIUMTEXT NOT NULL,
    `readAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `scout_page_leadId_idx`(`leadId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `scout_block` (
    `kind` ENUM('DOMAIN', 'EMAIL', 'PHONE', 'AUTHOR') NOT NULL,
    `value` VARCHAR(254) NOT NULL,
    `addedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    PRIMARY KEY (`kind`, `value`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `scout_contact` ADD CONSTRAINT `scout_contact_leadId_fkey` FOREIGN KEY (`leadId`) REFERENCES `scout_lead`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `scout_page` ADD CONSTRAINT `scout_page_leadId_fkey` FOREIGN KEY (`leadId`) REFERENCES `scout_lead`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
