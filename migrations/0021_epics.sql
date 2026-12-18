-- Migration number: 0021 	 2026-12-18T09:00:00.000Z
-- Epics: a label with a place in the Epics panel; every story with the label is in the epic
CREATE TABLE "Epic" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "projectId" TEXT NOT NULL,
    "labelId" TEXT NOT NULL,
    "position" REAL NOT NULL,
    "description" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "Epic_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "Epic_labelId_fkey" FOREIGN KEY ("labelId") REFERENCES "Label" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "Epic_labelId_key" ON "Epic"("labelId");
CREATE INDEX "Epic_projectId_position_idx" ON "Epic"("projectId", "position");
