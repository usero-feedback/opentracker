-- Migration number: 0020 	 2026-12-18T08:00:00.000Z
-- Project settings: iteration schedule changes, point scale, velocity window, estimable bugs and chores
ALTER TABLE "Project" ADD COLUMN "iterationSchedule" TEXT;
ALTER TABLE "Project" ADD COLUMN "pointScale" TEXT NOT NULL DEFAULT 'powers';
ALTER TABLE "Project" ADD COLUMN "velocityWindow" INTEGER NOT NULL DEFAULT 3;
ALTER TABLE "Project" ADD COLUMN "estimateBugsAndChores" BOOLEAN NOT NULL DEFAULT false;
-- Projects that already estimate bugs or chores keep doing so, so their velocity doesn't drop
UPDATE "Project" SET "estimateBugsAndChores" = true
WHERE "id" IN (SELECT DISTINCT "projectId" FROM "Story" WHERE "type" IN ('bug', 'chore') AND "points" IS NOT NULL);
