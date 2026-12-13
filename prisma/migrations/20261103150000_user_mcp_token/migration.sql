-- AlterTable
ALTER TABLE `user` ADD COLUMN `mcpTokenHash` CHAR(64) NULL,
    ADD COLUMN `mcpTokenCreatedAt` DATETIME(3) NULL,
    ADD COLUMN `mcpTokenLastUsedAt` DATETIME(3) NULL;

-- CreateIndex
CREATE UNIQUE INDEX `user_mcpTokenHash_key` ON `user`(`mcpTokenHash`);
