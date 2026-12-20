-- Old WhatsApp data mixed two people's phones, so it is removed (confirmed 2026-12-20).
-- WhatsApp stored_file rows (whatsapp = 1, waAccountId NULL) are NOT deleted here: scripts/whatsapp-reset.mjs
-- deletes their files on disk first and then the rows, since SQL cannot remove files.
DELETE FROM `wa_message`;
DELETE FROM `wa_chat`;
UPDATE `mcp_request` SET `status` = 'DECLINED', `decidedAt` = NOW(), `result` = 'Expired: WhatsApp moved to per-person accounts.', `isError` = 1 WHERE `status` = 'PENDING' AND `tool` LIKE 'whatsapp\_%';

-- DropForeignKey
ALTER TABLE `wa_message` DROP FOREIGN KEY `wa_message_chatJid_fkey`;

-- DropIndex
DROP INDEX `wa_chat_lastMessageAt_idx` ON `wa_chat`;

-- DropIndex
DROP INDEX `wa_chat_phone_idx` ON `wa_chat`;

-- DropIndex
DROP INDEX `wa_message_chatJid_sentAt_idx` ON `wa_message`;

-- DropIndex
DROP INDEX `wa_message_chatJid_waId_key` ON `wa_message`;

-- AlterTable
ALTER TABLE `stored_file` ADD COLUMN `waAccountId` VARCHAR(191) NULL;

-- AlterTable
ALTER TABLE `wa_chat` DROP PRIMARY KEY,
    ADD COLUMN `accountId` VARCHAR(191) NOT NULL,
    ADD COLUMN `id` VARCHAR(191) NOT NULL,
    ADD PRIMARY KEY (`id`);

-- AlterTable
ALTER TABLE `wa_message` DROP COLUMN `chatJid`,
    ADD COLUMN `chatId` VARCHAR(191) NOT NULL,
    ADD COLUMN `sentById` VARCHAR(191) NULL;

-- CreateTable
CREATE TABLE `wa_account` (
    `id` VARCHAR(191) NOT NULL,
    `kind` ENUM('COMPANY', 'PERSONAL') NOT NULL,
    `userId` VARCHAR(191) NULL,
    `phone` VARCHAR(32) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `linkedAt` DATETIME(3) NULL,

    UNIQUE INDEX `wa_account_userId_key`(`userId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateIndex
CREATE INDEX `wa_chat_accountId_lastMessageAt_idx` ON `wa_chat`(`accountId`, `lastMessageAt`);

-- CreateIndex
CREATE INDEX `wa_chat_accountId_phone_idx` ON `wa_chat`(`accountId`, `phone`);

-- CreateIndex
CREATE UNIQUE INDEX `wa_chat_accountId_jid_key` ON `wa_chat`(`accountId`, `jid`);

-- CreateIndex
CREATE INDEX `wa_message_chatId_sentAt_idx` ON `wa_message`(`chatId`, `sentAt`);

-- CreateIndex
CREATE UNIQUE INDEX `wa_message_chatId_waId_key` ON `wa_message`(`chatId`, `waId`);

-- AddForeignKey
ALTER TABLE `stored_file` ADD CONSTRAINT `stored_file_waAccountId_fkey` FOREIGN KEY (`waAccountId`) REFERENCES `wa_account`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `wa_account` ADD CONSTRAINT `wa_account_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `user`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `wa_chat` ADD CONSTRAINT `wa_chat_accountId_fkey` FOREIGN KEY (`accountId`) REFERENCES `wa_account`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `wa_message` ADD CONSTRAINT `wa_message_chatId_fkey` FOREIGN KEY (`chatId`) REFERENCES `wa_chat`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `wa_message` ADD CONSTRAINT `wa_message_sentById_fkey` FOREIGN KEY (`sentById`) REFERENCES `user`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

