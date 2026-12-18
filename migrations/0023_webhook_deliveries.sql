-- Migration number: 0023 	 2026-12-18T12:00:00.000Z
-- Each webhook's last few deliveries, for its log in Settings
CREATE TABLE "WebhookDelivery" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "webhookId" TEXT NOT NULL,
    "event" TEXT NOT NULL,
    "status" INTEGER,
    "error" TEXT,
    "sentAt" DATETIME NOT NULL,
    CONSTRAINT "WebhookDelivery_webhookId_fkey" FOREIGN KEY ("webhookId") REFERENCES "Webhook" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "WebhookDelivery_webhookId_sentAt_idx" ON "WebhookDelivery"("webhookId", "sentAt");

-- A project's activity, newest first, without scanning every project's history
CREATE INDEX "StoryEvent_projectId_createdAt_idx" ON "StoryEvent"("projectId", "createdAt");
