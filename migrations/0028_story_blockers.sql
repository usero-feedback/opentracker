-- Migration number: 0028 	 2026-12-22T15:30:00.000Z
-- Stories that wait for other stories; the typed note stays in Story.blockedReason
CREATE TABLE "StoryBlocker" (
    "storyId" TEXT NOT NULL,
    "blockerId" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY ("storyId", "blockerId"),
    CONSTRAINT "StoryBlocker_storyId_fkey" FOREIGN KEY ("storyId") REFERENCES "Story" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "StoryBlocker_blockerId_fkey" FOREIGN KEY ("blockerId") REFERENCES "Story" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "StoryBlocker_projectId_storyId_blockerId_idx" ON "StoryBlocker"("projectId", "storyId", "blockerId");
CREATE INDEX "StoryBlocker_blockerId_idx" ON "StoryBlocker"("blockerId");
