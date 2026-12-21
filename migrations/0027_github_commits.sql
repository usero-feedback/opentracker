-- Migration number: 0027 	 2026-12-22T09:00:00.000Z
-- Commits and pull requests that move stories: who may send them, and what each story has already heard about
ALTER TABLE "Comment" ADD COLUMN "githubLogin" TEXT;
CREATE TABLE "GitHubConnection" (
    "projectId" TEXT NOT NULL PRIMARY KEY,
    "secretSalt" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastAt" DATETIME,
    "lastEvent" TEXT,
    "lastError" TEXT,
    CONSTRAINT "GitHubConnection_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE TABLE "GitHubRepo" (
    "projectId" TEXT NOT NULL,
    "url" TEXT NOT NULL,
    "isPrivate" BOOLEAN NOT NULL,

    PRIMARY KEY ("projectId", "url"),
    CONSTRAINT "GitHubRepo_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE TABLE "StoryGitHubRef" (
    "storyId" TEXT NOT NULL,
    "ref" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,

    PRIMARY KEY ("storyId", "ref"),
    CONSTRAINT "StoryGitHubRef_storyId_fkey" FOREIGN KEY ("storyId") REFERENCES "Story" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
