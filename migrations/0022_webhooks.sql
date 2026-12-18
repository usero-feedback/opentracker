-- Migration number: 0022 	 2026-12-18T10:00:00.000Z
-- Webhooks: URLs that get a signed POST when a project changes, and how many POSTs each project made this hour
CREATE TABLE "Webhook" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "projectId" TEXT NOT NULL,
    "slot" INTEGER NOT NULL,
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
CREATE UNIQUE INDEX "Webhook_projectId_slot_key" ON "Webhook"("projectId", "slot");
CREATE TABLE "WebhookUsage" (
    "projectId" TEXT NOT NULL PRIMARY KEY,
    "hour" DATETIME NOT NULL,
    "posts" INTEGER NOT NULL,
    CONSTRAINT "WebhookUsage_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
