-- Migration number: 0032 	 2026-12-24T17:00:00.000Z
-- When a story was last rejected after a review, so the reason of an undone or earlier reject is told apart. Null is not known
ALTER TABLE "Story" ADD COLUMN "rejectedAt" DATETIME;
