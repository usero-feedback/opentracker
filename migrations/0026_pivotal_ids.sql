-- Migration number: 0026 	 2026-12-22T00:00:00.000Z
-- A story's id in Pivotal Tracker, so ids cited in old commits still find it
ALTER TABLE "Story" ADD COLUMN "pivotalId" TEXT;
-- Where to go on giving stories imported before this their id; null once a project is done
ALTER TABLE "Project" ADD COLUMN "pivotalIdsFrom" INTEGER DEFAULT 0;
CREATE INDEX "Story_projectId_pivotalId_idx" ON "Story"("projectId", "pivotalId");
