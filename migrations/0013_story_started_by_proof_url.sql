-- Hand-written ADD COLUMNs; Prisma's diff rebuilds Story for the foreign key
ALTER TABLE "Story" ADD COLUMN "startedAt" DATETIME;
ALTER TABLE "Story" ADD COLUMN "startedByKeyId" TEXT REFERENCES "ApiKey" ("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "Story" ADD COLUMN "proofUrl" TEXT;
CREATE INDEX "Story_startedByKeyId_idx" ON "Story"("startedByKeyId");
