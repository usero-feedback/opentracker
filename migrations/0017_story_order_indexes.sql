-- Board order within a state, so next_story and list_stories stop sorting whole state groups; replaces [projectId, state]
DROP INDEX "Story_projectId_state_idx";
CREATE INDEX "Story_projectId_state_position_idx" ON "Story"("projectId", "state", "position");

-- This iteration's accepts, read on every board load, without scanning every accepted story
CREATE INDEX "Story_projectId_state_acceptedAt_idx" ON "Story"("projectId", "state", "acceptedAt");
