-- Migration number: 0030 	 2026-12-24T13:00:00.000Z
-- How many changes each project has had, so an open board can tell when it missed one
CREATE TABLE "BoardChange" (
    "projectId" TEXT NOT NULL PRIMARY KEY,
    "last" INTEGER NOT NULL,
    CONSTRAINT "BoardChange_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
