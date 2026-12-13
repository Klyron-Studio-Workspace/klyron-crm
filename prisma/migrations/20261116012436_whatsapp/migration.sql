-- AlterTable
ALTER TABLE `org_settings` ADD COLUMN `whatsappAiContext` BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE `stored_file` ADD COLUMN `whatsapp` BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE `wa_chat` (
    `jid` VARCHAR(100) NOT NULL,
    `name` VARCHAR(255) NULL,
    `phone` VARCHAR(32) NULL,
    `isGroup` BOOLEAN NOT NULL DEFAULT false,
    `unread` INTEGER NOT NULL DEFAULT 0,
    `lastMessageAt` DATETIME(3) NULL,
    `lastPreview` VARCHAR(255) NULL,

    INDEX `wa_chat_lastMessageAt_idx`(`lastMessageAt`),
    INDEX `wa_chat_phone_idx`(`phone`),
    PRIMARY KEY (`jid`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `wa_message` (
    `id` VARCHAR(191) NOT NULL,
    `chatJid` VARCHAR(100) NOT NULL,
    `waId` VARCHAR(128) NOT NULL,
    `fromMe` BOOLEAN NOT NULL,
    `senderJid` VARCHAR(100) NULL,
    `senderName` VARCHAR(255) NULL,
    `body` TEXT NULL,
    `type` VARCHAR(40) NOT NULL,
    `mediaMime` VARCHAR(120) NULL,
    `mediaName` VARCHAR(255) NULL,
    `raw` MEDIUMTEXT NULL,
    `fileId` VARCHAR(191) NULL,
    `sentAt` DATETIME(3) NOT NULL,
    `editedAt` DATETIME(3) NULL,
    `deletedAt` DATETIME(3) NULL,

    UNIQUE INDEX `wa_message_fileId_key`(`fileId`),
    INDEX `wa_message_chatJid_sentAt_idx`(`chatJid`, `sentAt`),
    UNIQUE INDEX `wa_message_chatJid_waId_key`(`chatJid`, `waId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `wa_message` ADD CONSTRAINT `wa_message_chatJid_fkey` FOREIGN KEY (`chatJid`) REFERENCES `wa_chat`(`jid`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `wa_message` ADD CONSTRAINT `wa_message_fileId_fkey` FOREIGN KEY (`fileId`) REFERENCES `stored_file`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
