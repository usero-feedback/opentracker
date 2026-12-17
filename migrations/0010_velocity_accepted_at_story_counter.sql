-- Plain ADD COLUMNs: Prisma's diff redefines Project, and dropping it would cascade-delete every story.
ALTER TABLE "Story" ADD COLUMN "acceptedAt" DATETIME;
ALTER TABLE "Project" ADD COLUMN "velocityOverride" INTEGER;
ALTER TABLE "Project" ADD COLUMN "nextStoryNumber" INTEGER NOT NULL DEFAULT 1;

-- Accepted stories never recorded when; updatedAt is the closest we have.
UPDATE "Story" SET "acceptedAt" = "updatedAt" WHERE "state" = 'accepted';

-- Invariant: icebox = unscheduled = no iteration. Stories started from the icebox kept a null iteration,
-- and stories set to Unscheduled in the edit form kept theirs and vanished from the board.
UPDATE "Story" SET "iteration" = NULL WHERE "state" = 'unscheduled' AND "iteration" IS NOT NULL;
UPDATE "Story" SET "iteration" = 1 WHERE "state" <> 'unscheduled' AND "iteration" IS NULL;

UPDATE "Project" SET "nextStoryNumber" = COALESCE((SELECT MAX("number") FROM "Story" WHERE "Story"."projectId" = "Project"."id"), 0) + 1;
