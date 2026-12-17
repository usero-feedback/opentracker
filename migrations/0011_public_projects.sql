-- Plain ADD COLUMN: Prisma's diff redefines Project, and dropping it would cascade-delete every story.
ALTER TABLE "Project" ADD COLUMN "isPublic" BOOLEAN NOT NULL DEFAULT false;
