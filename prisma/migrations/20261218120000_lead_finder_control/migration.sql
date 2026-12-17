-- AlterTable
ALTER TABLE `scout_lead` ADD COLUMN `addedById` VARCHAR(40) NULL,
    ADD COLUMN `myReason` VARCHAR(500) NULL,
    ADD COLUMN `myScore` INTEGER NULL,
    ADD COLUMN `notes` TEXT NULL,
    ADD COLUMN `scoredById` VARCHAR(40) NULL,
    ADD COLUMN `sendToId` VARCHAR(40) NULL,
    ADD COLUMN `shownScore` INTEGER NULL,
    ADD COLUMN `updatedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    MODIFY `stage` ENUM('FOUND', 'CHECKED', 'ASSESSED', 'APPROVED', 'REJECTED', 'CONTACTED', 'EXPIRED', 'NEVER') NOT NULL DEFAULT 'FOUND';

-- CreateIndex
CREATE INDEX `scout_lead_stage_foundAt_idx` ON `scout_lead`(`stage`, `foundAt`);

-- CreateIndex
CREATE INDEX `scout_lead_stage_shownScore_idx` ON `scout_lead`(`stage`, `shownScore`);


-- Move existing leads into the six statuses (lib/lead-finder/status.ts migrationTarget).
UPDATE `scout_lead` SET `stage` = 'NEVER' WHERE `stage` = 'REJECTED' AND `rejectReason` = 'Never contact';
UPDATE `scout_lead` SET `stage` = 'REJECTED', `rejectReason` = 'AI: skipped' WHERE `stage` = 'ASSESSED' AND `verdict` = 'SKIP';
UPDATE `scout_lead` SET `stage` = 'REJECTED', `rejectReason` = 'AI: low score' WHERE `stage` = 'ASSESSED' AND `verdict` = 'CONTACT' AND COALESCE(`score`, 0) < 50;
UPDATE `scout_lead` SET `shownScore` = `score`;
