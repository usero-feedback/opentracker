-- Migration number: 0024 	 2026-12-21T17:30:00.000Z
ALTER TABLE "User" ADD COLUMN "googleId" TEXT;
-- Raised to end every session signed in before; sessions from before this column count as 0
ALTER TABLE "User" ADD COLUMN "sessionVersion" INTEGER NOT NULL DEFAULT 0;
CREATE UNIQUE INDEX "User_googleId_key" ON "User"("googleId");
