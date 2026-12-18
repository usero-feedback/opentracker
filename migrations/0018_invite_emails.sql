-- Migration number: 0018 	 2026-12-18T07:00:00.000Z
-- A log of invite emails sent, for the per-sender and per-address limits
CREATE TABLE "InviteEmail" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "InviteEmail_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "InviteEmail_userId_createdAt_idx" ON "InviteEmail"("userId", "createdAt");
CREATE INDEX "InviteEmail_email_createdAt_idx" ON "InviteEmail"("email", "createdAt");
