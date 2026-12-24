-- Migration number: 0031 	 2026-12-24T13:30:00.000Z
-- When a story waiting for review was finished, and its last few moves for undo. Nullable ADD COLUMNs: the version before runs on
ALTER TABLE "Story" ADD COLUMN "finishedAt" DATETIME;
ALTER TABLE "Story" ADD COLUMN "recentMoves" TEXT;

-- The first time it was finished or delivered since it was last sent back; null when history doesn't say.
-- Can run again, which puts right what the version before leaves stale after a rollback
UPDATE "Story" SET "finishedAt" = (
    SELECT MIN("done"."createdAt") FROM "StoryEvent" AS "done"
    WHERE "done"."storyId" = "Story"."id"
        AND "done"."field" = 'state'
        AND "done"."newValue" IN ('finished', 'delivered')
        AND "done"."createdAt" > COALESCE((
            SELECT MAX("back"."createdAt") FROM "StoryEvent" AS "back"
            WHERE "back"."storyId" = "Story"."id"
                AND "back"."field" = 'state'
                AND "back"."newValue" IN ('unscheduled', 'unstarted', 'started', 'rejected')
        ), '')
)
WHERE "state" IN ('finished', 'delivered');
