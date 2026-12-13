-- AlterTable
ALTER TABLE `scout_lead` ADD COLUMN `area` VARCHAR(20) NULL,
    ADD COLUMN `company` VARCHAR(10) NULL;

-- Every shop found so far came from Karachi.
UPDATE `scout_lead` SET `area` = 'karachi' WHERE `kind` = 'SHOP';
