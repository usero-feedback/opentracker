-- Migration number: 0022 	 2026-12-18T10:00:00.000Z
-- Webhooks: URLs that get a signed POST when a project changes
CREATE TABLE "Webhook" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "projectId" TEXT NOT NULL,
    "url" TEXT NOT NULL,
    "secret" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastStatus" INTEGER,
    "lastError" TEXT,
    "lastSentAt" DATETIME,
    "failures" INTEGER NOT NULL DEFAULT 0,
    "disabledAt" DATETIME,
    CONSTRAINT "Webhook_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "Webhook_projectId_idx" ON "Webhook"("projectId");
