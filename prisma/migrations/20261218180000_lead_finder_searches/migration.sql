-- AlterTable
ALTER TABLE `scout_lead` ADD COLUMN `claimedBy` VARCHAR(30) NULL,
    ADD COLUMN `ownerId` VARCHAR(191) NULL;

-- CreateTable
CREATE TABLE `scout_search` (
    `id` VARCHAR(191) NOT NULL,
    `ownerId` VARCHAR(191) NOT NULL,
    `kind` ENUM('SHOPS', 'REDDIT', 'JUDGE') NOT NULL,
    `area` VARCHAR(20) NULL,
    `state` ENUM('RUNNING', 'PAUSED', 'DONE', 'STOPPED', 'FAILED') NOT NULL DEFAULT 'RUNNING',
    `doing` VARCHAR(255) NOT NULL DEFAULT 'Starting',
    `counts` JSON NOT NULL,
    `log` JSON NOT NULL,
    `failures` INTEGER NOT NULL DEFAULT 0,
    `retryAt` DATETIME(3) NULL,
    `startedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `endedAt` DATETIME(3) NULL,

    INDEX `scout_search_ownerId_state_idx`(`ownerId`, `state`),
    INDEX `scout_search_state_retryAt_idx`(`state`, `retryAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateIndex
CREATE INDEX `scout_lead_ownerId_stage_idx` ON `scout_lead`(`ownerId`, `stage`);

-- CreateIndex
CREATE INDEX `scout_lead_claimedBy_idx` ON `scout_lead`(`claimedBy`);

-- CreateIndex
CREATE INDEX `scout_lead_area_stage_claimedBy_idx` ON `scout_lead`(`area`, `stage`, `claimedBy`);

-- AddForeignKey
ALTER TABLE `scout_lead` ADD CONSTRAINT `scout_lead_ownerId_fkey` FOREIGN KEY (`ownerId`) REFERENCES `user`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `scout_search` ADD CONSTRAINT `scout_search_ownerId_fkey` FOREIGN KEY (`ownerId`) REFERENCES `user`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;


-- Leads someone added by hand belong to that person. Everything else starts Unassigned.
UPDATE `scout_lead` SET `ownerId` = `addedById` WHERE `addedById` IS NOT NULL AND `addedById` IN (SELECT `id` FROM `user`);
