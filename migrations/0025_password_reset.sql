-- Migration number: 0025 	 2026-12-21T22:45:00.000Z
-- The one reset link that works for an account; only its hash is stored
ALTER TABLE "User" ADD COLUMN "resetTokenHash" TEXT;
ALTER TABLE "User" ADD COLUMN "resetExpiresAt" DATETIME;
CREATE UNIQUE INDEX "User_resetTokenHash_key" ON "User"("resetTokenHash");
-- A day's log of who asked for a reset, for the send limits; keyed hashes, so it holds no address and no IP
CREATE TABLE "PasswordResetAsk" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "emailHash" TEXT NOT NULL,
    "ipHash" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "PasswordResetAsk_emailHash_createdAt_idx" ON "PasswordResetAsk"("emailHash", "createdAt");
CREATE INDEX "PasswordResetAsk_ipHash_createdAt_idx" ON "PasswordResetAsk"("ipHash", "createdAt");
CREATE INDEX "PasswordResetAsk_createdAt_idx" ON "PasswordResetAsk"("createdAt");
