-- Migration number: 0029 	 2026-12-23T01:00:00.000Z
-- The name someone chose, and which agent wrote a comment. Hand-written ADD COLUMNs; Prisma's diff rebuilds Comment for the foreign key
ALTER TABLE "User" ADD COLUMN "name" TEXT;
ALTER TABLE "Comment" ADD COLUMN "apiKeyId" TEXT REFERENCES "ApiKey" ("id") ON DELETE SET NULL ON UPDATE CASCADE;
CREATE INDEX "Comment_apiKeyId_idx" ON "Comment"("apiKeyId");
